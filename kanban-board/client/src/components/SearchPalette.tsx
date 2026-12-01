import { useEffect, useRef, useState } from "react";
import {
  api,
  SNIPPET_MARK_END,
  SNIPPET_MARK_START,
  type SearchHit,
} from "../lib/api";
import { navigate } from "../hooks/useHashRoute";
import { Input } from "./ui/input";

// A lexical hit's snippet arrives with each matched term wrapped in the
// SNIPPET_MARK bytes; render those spans as highlights.
function snippetNodes(snippet: string) {
  return snippet.split(SNIPPET_MARK_START).map((seg, i) => {
    if (i === 0) return seg;
    const cut = seg.indexOf(SNIPPET_MARK_END);
    if (cut === -1) return seg;
    return (
      <span key={i}>
        <mark className="bg-transparent font-semibold text-foreground">
          {seg.slice(0, cut)}
        </mark>
        {seg.slice(cut + 1)}
      </span>
    );
  });
}

const DEBOUNCE_MS = 150;

export function SearchPalette({
  open,
  onClose,
  projectSlug,
}: {
  open: boolean;
  onClose: () => void;
  projectSlug?: string;
}) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [active, setActive] = useState(0);
  const [thisBoardOnly, setThisBoardOnly] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setActive(0);
      inputRef.current?.focus();
    } else {
      setQ("");
      setHits([]);
    }
  }, [open]);

  useEffect(() => {
    if (!open || q.trim() === "") {
      setHits([]);
      return;
    }
    // Debounced so a fast typist does not fire a request per keystroke. A stale
    // response that lands after a newer query is discarded via `cancelled`.
    let cancelled = false;
    const timer = setTimeout(() => {
      api
        .search({ q, project: thisBoardOnly && projectSlug ? projectSlug : undefined })
        .then((res) => {
          if (cancelled) return;
          setHits(res.hits);
          setActive(0);
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        });
    }, DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [q, open, thisBoardOnly, projectSlug]);

  if (!open) return null;

  const openHit = (hit: SearchHit) => {
    navigate(`/projects/${hit.projectSlug}/${hit.ticket}`);
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") return onClose();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, hits.length - 1));
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    }
    if (e.key === "Enter" && hits[active]) {
      e.preventDefault();
      openHit(hits[active]);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-24"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-lg border bg-background shadow-lg"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="border-b p-2">
          <Input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search all cards..."
            className="border-0 focus-visible:ring-0"
          />
        </div>

        {projectSlug && (
          <label className="flex items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={thisBoardOnly}
              onChange={(e) => setThisBoardOnly(e.target.checked)}
            />
            This board only
          </label>
        )}

        <ul className="max-h-96 overflow-y-auto">
          {hits.map((hit, i) => (
            <li key={hit.cardId}>
              <button
                type="button"
                onClick={() => openHit(hit)}
                onMouseEnter={() => setActive(i)}
                className={`flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left ${
                  i === active ? "bg-accent" : ""
                }`}
              >
                <span className="flex items-center gap-2">
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                    {hit.ticket}
                  </span>
                  <span className="font-medium">{hit.title}</span>
                </span>
                <span className="text-xs text-muted-foreground">
                  {hit.projectName} / {hit.columnTitle}
                </span>
                {hit.snippet && (
                  <span className="line-clamp-1 text-xs text-muted-foreground">
                    {snippetNodes(hit.snippet)}
                  </span>
                )}
              </button>
            </li>
          ))}
          {q.trim() !== "" && hits.length === 0 && (
            <li className="px-3 py-6 text-center text-sm text-muted-foreground">
              No matches
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
