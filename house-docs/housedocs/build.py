"""Build every page into a private cut and a public cut.

The private cut holds every section, with fact blocks filled. The public cut
holds only sections marked {public}; a fact block in one of them fails the
build. The assembled public cut, index included, passes the scan in scan.py
or the build fails. Any failure leaves the previous output in place: both
cuts are written to a fresh folder and swapped in only when everything built.
"""

from __future__ import annotations

import hashlib
import html
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from . import config, facts, staleness
from .page import Page, PageError, parse_page
from .scan import Scanner

# The settings in use; build() sets them, and anything rendered outside a build reads the settings file.
S: config.Settings | None = None


def _s() -> config.Settings:
    global S
    if S is None:
        S = config.load()
    return S

# Comments are dropped: the stylesheet is inlined in the public cut, which the scan does not read.
CSS = re.sub(r"/\*.*?\*/\s*", "", Path(__file__).with_name("style.css").read_text(encoding="utf-8"), flags=re.S)
IMAGES = "images"
INTRO_FILE = "intro.md"
# The top bar's mark when [site] logo is empty: a house outline drawn in the bar's colours.
BUILTIN_MARK = ('<svg aria-hidden="true" viewBox="0 0 48 48"><path d="M6 23 24 8l18 15" fill="none" stroke="#fff" '
                'stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 21v19h24V21" fill="none" '
                'stroke="#fff" stroke-width="4" stroke-linejoin="round"/><rect x="20" y="28" width="8" height="12" '
                'fill="var(--accent)"/></svg>')


def _site() -> str:
    return _s().name


def _mark() -> str:
    logo = _s().site_path("logo")
    if not logo:
        return BUILTIN_MARK
    svg = re.sub(r"\s+", " ", logo.read_text(encoding="utf-8")).strip()
    return svg.replace("<svg ", '<svg aria-hidden="true" ', 1)
H2 = re.compile(r'<h2 id="([^"]*)">(.*?)</h2>', re.S)
PUBLIC_MARK = " (public)</h2>"


class BuildError(Exception):
    """The build failed; .errors lists every reason, each naming its page and line."""

    def __init__(self, errors: list[str]):
        super().__init__("\n".join(errors))
        self.errors = errors


def render_md(markdown: str) -> str:
    try:
        out = subprocess.run([_s().pandoc, "-f", "gfm", "-t", "html5", "--no-highlight", "--wrap=none"],
                             input=markdown, capture_output=True, text=True, timeout=60)
    except OSError as err:
        raise BuildError([f"pandoc: {err} (set [tools] pandoc in the settings file)"]) from None
    if out.returncode != 0:
        raise BuildError([f"pandoc: {out.stderr.strip()}"])
    # A link that leaves the site opens in a new tab.
    return re.sub(r'<a href="(https://[^"]+)"', r'<a href="\1" target="_blank" rel="noopener noreferrer"', out.stdout)


def wrap(title: str, body: str, up: str | None, cut: str | None = None, meta: str = "") -> str:
    """One whole HTML page: the top bar with the cut's badge, then the body. `meta` is extra head
    tags, used for the public cut's link preview."""
    badge = f'<span class="cut {cut}">{cut}</span>' if cut else ""
    nav = f'<a class="all" href="{up}">All pages</a>' if up else ""
    return ("<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">"
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
            "<meta name=\"robots\" content=\"noindex, nofollow\">"
            "<meta name=\"color-scheme\" content=\"light dark\">"
            + ("<link rel=\"icon\" href=\"favicon.ico\">" if _s().site_path("favicon") else "")
            + f"<title>{html.escape(title)}</title>{meta}<style>{CSS}</style></head>\n"
            f"<body><header class=\"top\"><div class=\"bar\"><a class=\"brand\" href=\"index.html\">{_mark()}"
            f"<span>{html.escape(_site())}</span></a><span class=\"spacer\"></span>{nav}{badge}</div></header>\n"
            f"<main>{body}</main></body></html>\n")


DIAGRAM = re.compile(r"\{\{diagram\s+([a-z0-9][a-z0-9-]*)\s*\}\}")
SVG_TEXT = re.compile(r">([^<>]+)<")
CARD_LINK = re.compile(r'href\s*=\s*["\']#card-([^"\']*)["\']')
SVG_REFUSED = re.compile(r"<script|<foreignObject|\son[a-z]+\s*=|(?:href|src)\s*=\s*[\"'](?!#)", re.I)


IMAGE = re.compile(r"\{\{image\s+([a-z0-9][a-z0-9-]*)\s*\}\}")
IMAGE_KEY = "IMAGE-"   # a diagram's name is lower case, so no diagram can share a key with a picture


def diagram_name(text: str) -> str | None:
    """The figure a line places, when the line is {{diagram name}} or {{image name}} and nothing else.
    A picture's key is IMAGE- and its name, which keeps it apart from every diagram."""
    m = IMAGE.fullmatch(text.strip())
    if m:
        return IMAGE_KEY + m.group(1)
    m = DIAGRAM.fullmatch(text.strip())
    return m.group(1) if m else None


def load_diagrams(pages: list[Page], diagrams_dir: Path,
                  intro: list[str] | None = None) -> tuple[dict[str, str], list[str]]:
    """Read every diagram the pages and the intro place. A diagram is an SVG file drawn by hand in
    diagrams/; one that is missing, isn't an SVG, or carries a script, an event handler or an outside
    reference is an error naming the page and line, or the intro paragraph."""
    placed = [(f"{page.path.name}:{lineno}", text)
              for page in pages for sec in page.sections for lineno, text in sec.body]
    placed += [(f"{INTRO_FILE}: paragraph {n}", par) for n, par in enumerate(intro or [], 1)]
    found: dict[str, str] = {}
    errors: list[str] = []
    for where, text in placed:
        name = diagram_name(text)
        if not name or name in found:
            continue
        if name.startswith(IMAGE_KEY):
            shot = name[len(IMAGE_KEY):]
            images = Path(diagrams_dir).parent / IMAGES
            try:
                caption = " ".join((images / f"{shot}.txt").read_text(encoding="utf-8").split())
            except OSError:
                caption = ""
            if not (images / f"{shot}.png").is_file():
                errors.append(f"{where}: no picture {shot}.png in {IMAGES}/")
            elif not caption:
                errors.append(f"{where}: picture {shot}.png has no caption in {IMAGES}/{shot}.txt")
            else:
                # Clicking the picture shows the enlarged copy over the page; the enlarged copy is itself
                # a link that covers the window, so a click on it or beside it puts it away. No script.
                src = f"{IMAGES}/{shot}.png"
                found[name] = (f'<a class="zoom" href="#shot-{shot}"><img src="{src}" alt="{html.escape(caption)}" '
                               f'loading="lazy"></a><figcaption>{html.escape(caption)}</figcaption>'
                               f'<a class="lightbox" id="shot-{shot}" href="#shot-closed" '
                               f'aria-label="Close the enlarged picture"><img src="{src}" alt="" loading="lazy"></a>')
            continue
        try:
            svg = (Path(diagrams_dir) / f"{name}.svg").read_text(encoding="utf-8").strip()
        except OSError:
            errors.append(f"{where}: no diagram {name}.svg in {Path(diagrams_dir).name}/")
            continue
        if not svg.startswith("<svg") or not svg.endswith("</svg>"):
            errors.append(f"{where}: diagram {name}.svg is not a single svg element")
        elif SVG_REFUSED.search(svg):
            errors.append(f"{where}: diagram {name}.svg holds a script, an event handler or an outside reference")
        else:
            found[name] = svg
    return found, errors


def _slot(name: str) -> str:
    return f"diagramslot-{name}-diagramslot"


def _with_slots(lines: list[tuple[int, str]]) -> list[tuple[int, str]]:
    """Diagram lines become a token pandoc carries through as its own paragraph."""
    return [(n, _slot(diagram_name(t)) if diagram_name(t) else t) for n, t in lines]


def _place_diagrams(rendered: str, diagrams: dict[str, str]) -> str:
    for name, svg in diagrams.items():
        kind = "shot" if name.startswith(IMAGE_KEY) else "dg"
        rendered = rendered.replace(f"<p>{_slot(name)}</p>", f'<figure class="{kind}">{svg}</figure>')
    return rendered


def placed_images(pages: list[Page], intro: list[str], public_only: bool) -> set[str]:
    """Names of the pictures the given pages and the intro place; with public_only, only those a
    public section places, so a picture in a private section never reaches the public cut."""
    lines = list(intro) + [t for p in pages for s in p.sections if s.public or not public_only for _, t in s.body]
    names = {diagram_name(t) for t in lines}
    return {n[len(IMAGE_KEY):] for n in names if n and n.startswith(IMAGE_KEY)}


def own_pill(page: Page, tag: str) -> str:
    """The 'My own ...' pill: the commercial product this system stands in for, on both cuts.
    With my_own_url in the header the pill links to the product in a new tab."""
    own = page.header.get("my_own")
    if not own:
        return ""
    label = f"My own <b>{html.escape(str(own))}</b>"
    url = page.header.get("my_own_url")
    if url:
        return (f'<a class="own" href="{html.escape(str(url), quote=True)}" target="_blank" '
                f'rel="noopener noreferrer">{label}</a>')
    return f'<{tag} class="own">{label}</{tag}>'


MD_LINK = re.compile(r"\[([^\]\[]+)\]\((https://[^\s()]+)\)")


def inline(text: str) -> str:
    """A summary as HTML: everything escaped, except [words](https://...) which becomes a link
    that opens in a new tab."""
    out, last = [], 0
    for m in MD_LINK.finditer(text):
        out.append(html.escape(text[last:m.start()]))
        out.append(f'<a href="{html.escape(m.group(2), quote=True)}" target="_blank" '
                   f'rel="noopener noreferrer">{html.escape(m.group(1))}</a>')
        last = m.end()
    out.append(html.escape(text[last:]))
    return "".join(out)


def public_blurb(page: Page) -> str:
    """The public cut's one-line description: public_summary where a page has one, else its summary.
    Either goes through the scan, so a summary that names a machine fails the build until the page
    gets a public_summary that doesn't."""
    return str(page.header.get("public_summary") or page.header["summary"])


def plain(text: str) -> str:
    """A summary with its [words](https://...) links reduced to the words."""
    return MD_LINK.sub(lambda m: m.group(1), text)


def first_sentence(text: str) -> str:
    m = re.match(r"(.+?[.!?])(\s|$)", text, re.S)
    return m.group(1) if m else text


# Link preview pictures, when present, are cards/<slug>.jpg beside pages/, drawn at this size.
CARD_SIZE = (1200, 630)


def share_meta(slug: str, title: str, description: str, cards_dir: Path | None) -> str:
    """Head tags that give a shared link its preview box: Open Graph plus the large-picture card.
    Public cut only, and only when [site] public_url is set, since the tags need whole addresses.
    The picture tags appear only when cards/<slug>.jpg exists; its address carries a short hash of
    the file, so a redrawn picture is fetched again."""
    public_url = _s().public_url
    if not public_url:
        return ""

    def e(s: str) -> str:
        return html.escape(s, quote=True)
    url = f"{public_url}/" + ("" if slug == "index" else f"{slug}.html")
    tags = [f'<meta name="description" content="{e(description)}">',
            f'<meta property="og:type" content="{"website" if slug == "index" else "article"}">',
            f'<meta property="og:site_name" content="{e(_site())}">',
            f'<meta property="og:title" content="{e(title)}">',
            f'<meta property="og:description" content="{e(description)}">',
            f'<meta property="og:url" content="{e(url)}">']
    card = cards_dir / f"{slug}.jpg" if cards_dir else None
    if card and card.is_file():
        version = hashlib.sha256(card.read_bytes()).hexdigest()[:8]
        tags += [f'<meta property="og:image" content="{public_url}/cards/{slug}.jpg?v={version}">',
                 f'<meta property="og:image:width" content="{CARD_SIZE[0]}">',
                 f'<meta property="og:image:height" content="{CARD_SIZE[1]}">',
                 '<meta name="twitter:card" content="summary_large_image">']
    else:
        tags.append('<meta name="twitter:card" content="summary">')
    return "".join(tags)


def public_lede(page: Page) -> str:
    return f'<p class="lede">{inline(public_blurb(page))}</p>'


def own_line(page: Page) -> str:
    pill = own_pill(page, "span")
    return f'<p class="ownline">{pill}</p>' if pill else ""


def laid_out(rendered: str) -> str:
    """Rendered sections as cards beside a section list. A heading that ends in the private cut's
    public mark gets a badge, and its card and list entry are flagged."""
    cards, entries = [], []
    for chunk in re.split(r"(?=<h2 id=)", rendered):
        if not chunk.strip():
            continue
        is_public = PUBLIC_MARK in chunk
        if is_public:
            chunk = chunk.replace(PUBLIC_MARK, ' <span class="pill">public</span></h2>', 1)
        m = H2.search(chunk)
        if m:
            name = re.sub(r"<span class=\"pill\">.*?</span>", "", m.group(2)).strip()
            dot = '<span class="dot" title="public"></span>' if is_public else ""
            entries.append(f'<li><a href="#{m.group(1)}">{name}{dot}</a></li>')
        cards.append(f'<section class="sec{" open" if is_public else ""}">{chunk}</section>')
    toc = f'<nav class="toc"><p>On this page</p><ol>{"".join(entries)}</ol></nav>' if len(entries) > 1 else "<div></div>"
    return f'<div class="layout">{toc}<article>{"".join(cards)}</article></div>'


def _section_md(title: str, lines: list[tuple[int, str]]) -> str:
    return "\n".join([f"## {title}", *(text for _, text in lines)])


def public_lines(page: Page, diagrams: dict[str, str] | None = None) -> list[tuple[str, str]]:
    """Everything of this page the public cut shows, as (where, text), for the scan."""
    name = page.path.name
    out = [(f"{name}: title", page.title), (f"{name}: group", page.group),
           (f"{name}: reviewed", page.header["reviewed"])]
    if page.header.get("my_own"):
        out.append((f"{name}: my_own", str(page.header["my_own"])))
    if page.header.get("my_own_url"):
        out.append((f"{name}: my_own_url", str(page.header["my_own_url"])))
    field = "public_summary" if page.header.get("public_summary") else "summary"
    out.append((f"{name}: {field}", public_blurb(page)))
    for s in page.sections:
        if s.public:
            out.append((f"{name}:{s.line}", s.title))
            for n, t in s.body:
                placed = diagram_name(t)
                if placed and diagrams and placed in diagrams:
                    out += [(f"{name}:{n}: diagram {placed}", html.unescape(w).strip())
                            for w in SVG_TEXT.findall(diagrams[placed]) if w.strip()]
                else:
                    out.append((f"{name}:{n}", t))
    return out


def private_page(page: Page, registry, diagrams: dict[str, str] | None = None, status: dict | None = None) -> str:
    h = page.header
    parts = []
    for s in page.sections:
        lines = _with_slots(s.body)
        lines = lines if s.public else facts.expand(lines, page.path.name, registry)
        mark = " (public)" if s.public else ""
        parts.append(_section_md(s.title + mark, lines))
    body_md = "\n\n".join(parts)
    designs = h.get("designs", [])
    if designs:
        body_md += "\n\n## Design notes\n\n" + "\n".join(f"- {d}" for d in designs)
    sources = h.get("sources", {})
    if sources:
        body_md += "\n\n## Sources watched\n\n" + "\n".join(
            f"- {kind}: {', '.join(v) if isinstance(v, list) else v}" for kind, v in sources.items())
    head = (f'<div class="hero"><p class="kicker">{html.escape(page.group)}</p>'
            f"<h1>{html.escape(page.title)}</h1>{own_line(page)}"
            f"<p class=\"lede\">{inline(h['summary'])}</p>"
            f"<p class=\"meta\">Reviewed {html.escape(h['reviewed'])} by {html.escape(h['reviewed_by'])}.</p>"
            f"<p class=\"stale\">{html.escape(staleness.banner(page, status))}</p></div>")
    return head + laid_out(_place_diagrams(render_md(body_md), diagrams or {}))


def public_page(page: Page, diagrams: dict[str, str] | None = None) -> str:
    body_md = "\n\n".join(_section_md(s.title, _with_slots(s.body)) for s in page.sections if s.public)
    head = (f'<div class="hero"><p class="kicker">{html.escape(page.group)}</p>'
            f"<h1>{html.escape(page.title)}</h1>{own_line(page)}{public_lede(page)}"
            f"<p class=\"meta\">Reviewed {html.escape(page.header['reviewed'])}.</p></div>")
    if not body_md:
        return head + '<section class="sec"><p>Nothing on this page is public yet.</p></section>'
    return head + laid_out(_place_diagrams(render_md(body_md), diagrams or {}))


def _grouped(pages: list[Page]) -> list[tuple[str, list[Page]]]:
    groups: dict[str, list[Page]] = {}
    for p in sorted(pages, key=lambda p: p.title.lower()):
        groups.setdefault(p.group, []).append(p)
    order = [g for g in _s().groups if g in groups] + sorted(g for g in groups if g not in _s().groups)
    return [(g, groups[g]) for g in order]


def read_intro(path: Path) -> list[str]:
    """The index's opening paragraphs: plain text from the intro file beside pages/, one paragraph
    per blank-line-separated block. No markup except [words](https://...) links, and no fact blocks;
    a missing file means no intro.
    A paragraph that is a diagram line and nothing else places that diagram under the intro."""
    try:
        text = Path(path).read_text(encoding="utf-8")
    except OSError:
        return []
    return [" ".join(block.split()) for block in re.split(r"\n\s*\n", text) if block.strip()]


def index(pages: list[Page], private: bool, intro: list[str] | None = None,
          diagrams: dict[str, str] | None = None) -> str:
    """The page list by group; the summary, an unmarked header field, shows on the private index only.
    Diagrams the intro places sit centred between the intro and the page list."""
    prose = [par for par in intro or [] if not diagram_name(par)]
    lede = "".join(f'<p class="lede">{inline(par)}</p>' for par in prose)
    parts = [f'<div class="hero"><h1>{html.escape(_site())}</h1>{lede}</div>']
    for par in intro or []:
        name = diagram_name(par)
        if name and diagrams and name in diagrams:
            kind = "shot" if name.startswith(IMAGE_KEY) else "dg"
            parts.append(f'<figure class="{kind} overview">{diagrams[name]}</figure>')
    if not pages:
        parts.append('<section class="sec"><p>No pages yet.</p></section>')
    for group, items in _grouped(pages):
        parts.append(f'<section class="group"><h2>{html.escape(group)}</h2><ul class="pages">')
        for p in items:
            line = f'<a href="{p.slug}.html">{html.escape(p.title)}</a>'
            line += own_pill(p, "span")
            blurb = p.header["summary"] if private else public_blurb(p)
            line += f'<span class="sum">{inline(str(blurb))}</span>'
            parts.append(f'<li id="card-{p.slug}">{line}</li>')
        parts.append("</ul></section>")
    return "".join(parts)


def build(pages_dir: Path, out_dir: Path, scanner: Scanner, registry=None, diagrams_dir: Path | None = None,
          status_file: Path | None = None, cards_dir: Path | None = None,
          settings: config.Settings | None = None) -> list[Page]:
    """Build both cuts into out_dir/private and out_dir/public, or raise BuildError and change nothing.
    The private cut's banner lines come from the status file staleness.py writes, when one is given. Link preview
    pictures in cards_dir (cards/ beside pages/ by default) are copied into the public cut."""
    global S
    S = settings or _s()
    cards_dir = Path(pages_dir).parent / "cards" if cards_dir is None else Path(cards_dir)
    registry = facts.REGISTRY if registry is None else registry
    status = staleness.read_status(status_file) if status_file else None
    errors: list[str] = []
    pages: list[Page] = []
    for path in sorted(Path(pages_dir).glob("*.md")):
        try:
            pages.append(parse_page(path))
        except PageError as err:
            errors.append(str(err))
    intro = read_intro(Path(pages_dir).parent / INTRO_FILE)
    diagrams, diagram_errors = load_diagrams(
        pages, Path(pages_dir).parent / "diagrams" if diagrams_dir is None else diagrams_dir, intro)
    errors += diagram_errors
    # Fact blocks are private by construction. A diagram is not a fact: it may sit in a public section,
    # and its words go through the scan below.
    for page in pages:
        for s in page.sections:
            if s.public:
                errors += [f"{page.path.name}:{n}: a fact block in the public section '{s.title}'"
                           for n, text in s.body if facts.find_any(text) and not diagram_name(text)]
    errors += [f"{INTRO_FILE}: paragraph {n}: a fact block or other {{{{ in the intro"
               for n, par in enumerate(intro, 1) if "{{" in par and not diagram_name(par)]
    # The last gate: everything the public cut will show. A diagram the intro places is scanned by its words.
    scanned = [("index", _site())]
    for n, par in enumerate(intro, 1):
        placed = diagram_name(par)
        if not placed:
            scanned.append((f"{INTRO_FILE}: paragraph {n}", par))
        elif placed in diagrams:
            scanned += [(f"{INTRO_FILE}: paragraph {n}: diagram {placed}", html.unescape(w).strip())
                        for w in SVG_TEXT.findall(diagrams[placed]) if w.strip()]
    # A page whose header says "public: no" is left out of the public cut whole: no file, no index card.
    shown = [p for p in pages if p.header.get("public", "yes") != "no"]
    for page in shown:
        scanned += public_lines(page, diagrams)
    # A diagram on the index may link a label to a page's card there, as #card-<page>. Each cut lists
    # its own pages, so a link must name a page both cuts show.
    cards = {p.slug for p in shown}
    for n, par in enumerate(intro, 1):
        placed = diagram_name(par)
        if placed in diagrams:
            errors += [f"{INTRO_FILE}: paragraph {n}: diagram {placed} links to #card-{slug}, and the public index has no such card"
                       for slug in sorted(set(CARD_LINK.findall(diagrams[placed])) - cards)]
    errors += scanner.check(scanned)
    if errors:
        raise BuildError(errors)

    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix=".build-", dir=out_dir))
    try:
        favicon = S.site_path("favicon")
        for cut in ("private", "public"):
            (stage / cut).mkdir()
            if favicon:
                shutil.copyfile(favicon, stage / cut / "favicon.ico")
        images_dir = (Path(pages_dir).parent / "diagrams" if diagrams_dir is None else Path(diagrams_dir)).parent / IMAGES
        for cut, names in (("private", placed_images(pages, intro, False)), ("public", placed_images(shown, intro, True))):
            if names:
                (stage / cut / IMAGES).mkdir()
            for shot in sorted(names):
                shutil.copyfile(images_dir / f"{shot}.png", stage / cut / IMAGES / f"{shot}.png")
        for page in pages:
            try:
                priv = private_page(page, registry, diagrams, status)
            except PageError as err:
                errors.append(str(err))
                continue
            (stage / "private" / f"{page.slug}.html").write_text(wrap(page.title, priv, "index.html", "private"),
                                                                  encoding="utf-8")
            if page in shown:
                (stage / "public" / f"{page.slug}.html").write_text(
                    wrap(page.title, public_page(page, diagrams), "index.html", "public",
                         share_meta(page.slug, page.title, plain(public_blurb(page)), cards_dir)),
                    encoding="utf-8")
        if errors:
            raise BuildError(errors)
        prose = [par for par in intro if not diagram_name(par)]
        site_blurb = first_sentence(prose[0]) if prose else _site()
        for cut, private in (("private", True), ("public", False)):
            meta = "" if private else share_meta("index", _site(), site_blurb, cards_dir)
            (stage / cut / "index.html").write_text(
                wrap(_site(), index(pages if private else shown, private, intro, diagrams), None, cut, meta), encoding="utf-8")
        # Only the pictures of pages the public cut shows are copied, so a card drawn for a page
        # later marked "public: no" stays home.
        wanted = [cards_dir / "index.jpg"] + [cards_dir / f"{p.slug}.jpg" for p in shown]
        present = [c for c in wanted if c.is_file()]
        if present:
            (stage / "public" / "cards").mkdir()
            for c in present:
                shutil.copyfile(c, stage / "public" / "cards" / c.name)
        for cut in ("private", "public"):
            live = out_dir / cut
            if live.exists():
                trash = Path(tempfile.mkdtemp(prefix=".old-", dir=out_dir))
                live.rename(trash / cut)
                (stage / cut).rename(live)
                shutil.rmtree(trash)
            else:
                (stage / cut).rename(live)
    finally:
        shutil.rmtree(stage, ignore_errors=True)
    return pages
