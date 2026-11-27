"""Serve both cuts for reading at home.

Answers only the addresses and networks listed under [serve] allow in the
settings file (loopback alone by default); everyone else gets 403. Serves only
files under the output folder, with no directory listings. The root page links
the two cuts. Publishing the public cut somewhere else is a separate step.
"""

from __future__ import annotations

import ipaddress
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def root_page(site: str) -> bytes:
    """The landing page, in the same frame as the built pages."""
    from .build import wrap
    body = (f'<div class="hero"><h1>{site}</h1></div><ul class="pages cuts">'
            '<li><a href="/private/">Private cut</a><span class="sum">Everything, with the facts filled in.</span></li>'
            '<li><a href="/public/">Public cut</a><span class="sum">Only the sections marked public.</span></li></ul>')
    return wrap(site, body, None).replace('href="index.html"', 'href="/"').encode("utf-8")


def allowed(ip: str, nets: list) -> bool:
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return False
    if getattr(a, "ipv4_mapped", None):
        a = a.ipv4_mapped
    return any(a.version == n.version and a in n for n in nets)


class Handler(SimpleHTTPRequestHandler):
    server_version = "house-docs"
    sys_version = ""
    nets: list = []
    site = ""

    def _gate(self) -> bool:
        if allowed(self.client_address[0], self.nets):
            return True
        self.send_error(403)
        return False

    def do_GET(self):
        if not self._gate():
            return
        if self.path in ("/", "/index.html"):
            page = root_page(self.site)
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(page)))
            self.end_headers()
            self.wfile.write(page)
            return
        super().do_GET()

    def do_HEAD(self):
        if self._gate():
            super().do_HEAD()

    def list_directory(self, path):
        self.send_error(404)
        return None

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Robots-Tag", "noindex, nofollow")
        super().end_headers()


def serve(out_dir: Path, bind: str, port: int, nets: list, site: str) -> None:
    out_dir = Path(out_dir).resolve()
    handler = type("GatedHandler", (Handler,), {"nets": nets, "site": site})
    httpd = ThreadingHTTPServer((bind, port), partial(handler, directory=str(out_dir)))
    print(f"house-docs: serving {out_dir} on {bind}:{port}", flush=True)
    httpd.serve_forever()
