import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Board, type Card } from "@/lib/api";

type State = {
  board: Board | null;
  loading: boolean;
  error: string | null;
};

// The live-update stream's state, surfaced to the UI. The original bug here was
// not that the stream broke; it was that it broke SILENTLY, so a board could sit
// there looking correct and hours stale. Whatever the stream is doing, the user
// (and anyone debugging) can now see it.
export type LiveStatus = "connecting" | "live" | "reconnecting";

// `paused` suppresses live re-fetches while the user is mid-interaction (e.g.
// dragging a card), so an incoming server pulse can't clobber optimistic state.
// A pulse that arrives while paused is deferred and flushed on unpause.
export function useBoard(projectId: string, paused = false) {
  const [state, setState] = useState<State>({
    board: null,
    loading: true,
    error: null,
  });
  const [live, setLive] = useState<LiveStatus>("connecting");

  const refresh = useCallback(async () => {
    try {
      const board = await api.getBoard(projectId);
      setState({ board, loading: false, error: null });
    } catch (e) {
      setState({
        board: null,
        loading: false,
        error: e instanceof Error ? e.message : "failed to load board",
      });
    }
  }, [projectId]);

  useEffect(() => {
    setState({ board: null, loading: true, error: null });
    void refresh();
  }, [refresh]);

  // Live updates: subscribe to the server's SSE stream and re-fetch on any
  // change pulse (including CLI-originated ones). Heartbeat/open comments are
  // not `message` events, so they don't trigger a refresh.
  const pausedRef = useRef(paused);
  const pendingRef = useRef(false);
  useEffect(() => {
    pausedRef.current = paused;
    if (!paused && pendingRef.current) {
      pendingRef.current = false;
      void refresh();
    }
  }, [paused, refresh]);

  useEffect(() => {
    // Recovery has to be fast enough to feel live. The browser burns a few
    // seconds on its own retry before giving up, so a backoff starting at 1s and
    // doubling to 30s meant a server restart took ~18s to recover, which is
    // indistinguishable from broken. Start tight and cap low: the API is back
    // within a second or two, and a few extra requests against a down server
    // cost nothing.
    const MIN_DELAY = 400;
    const MAX_DELAY = 3000;
    // The server pings every 3s. Treat several missed pings as a dead stream.
    const STALE_MS = 10000;
    const WATCHDOG_MS = 2000;

    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let delay = MIN_DELAY;
    let closed = false;
    let lastSeen = Date.now();

    const reconnect = () => {
      if (closed) return;
      setLive("reconnecting");
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, MAX_DELAY);
    };

    const teardown = () => {
      es?.close();
      es = null;
    };

    const connect = () => {
      if (closed) return;
      lastSeen = Date.now();
      es = new EventSource("/api/events");

      es.onopen = () => {
        delay = MIN_DELAY;
        lastSeen = Date.now();
        setLive("live");
        // The stream may have missed pulses while it was down, so re-sync rather
        // than waiting for the next mutation to arrive.
        void refresh();
      };

      // Heartbeat. Proof of life only; it deliberately does not re-fetch.
      es.addEventListener("ping", () => {
        lastSeen = Date.now();
      });

      es.onmessage = () => {
        lastSeen = Date.now();
        if (pausedRef.current) {
          pendingRef.current = true;
          return;
        }
        void refresh();
      };

      // A browser reconnects on its own after a network-level drop, but when the
      // response is an HTTP error or the wrong content type it fails the stream
      // permanently: readyState goes to CLOSED and it never retries. Killing the
      // API makes the Vite proxy answer /api/events with "500 text/plain", which
      // trips exactly that. So we own the retry: tear the stream down on ANY
      // error and rebuild it. Rebuilding a stream that was merely reconnecting
      // costs one redundant request; NOT rebuilding a CLOSED one leaves the board
      // frozen forever, which is the bug this replaces.
      es.onerror = () => {
        if (closed) return;
        teardown();
        reconnect();
      };
    };

    connect();

    // The watchdog is what actually fixes this bug. An errored stream fires
    // onerror above, but a stream can also die WITHOUT any error: kill the API
    // behind the Vite dev proxy and the proxy holds this socket open with
    // nothing upstream. readyState stays OPEN, no event ever fires, and the
    // board goes quietly stale forever. Silence is the only symptom, so silence
    // is what we watch for.
    const watchdog = setInterval(() => {
      if (closed || Date.now() - lastSeen <= STALE_MS) return;
      teardown();
      reconnect();
    }, WATCHDOG_MS);

    return () => {
      closed = true;
      clearInterval(watchdog);
      if (retry) clearTimeout(retry);
      teardown();
    };
  }, [refresh]);

  const createColumn = useCallback(
    async (title: string, position?: number) => {
      await api.createColumn(projectId, title, position);
      await refresh();
    },
    [projectId, refresh],
  );

  const updateColumn = useCallback(
    async (id: string, patch: { title?: string; order?: number }) => {
      await api.updateColumn(projectId, id, patch);
      await refresh();
    },
    [projectId, refresh],
  );

  const deleteColumn = useCallback(
    async (id: string) => {
      await api.deleteColumn(projectId, id);
      await refresh();
    },
    [projectId, refresh],
  );

  const createCard = useCallback(
    async (columnId: string, title: string, description: string) => {
      await api.createCard(projectId, columnId, title, description);
      await refresh();
    },
    [projectId, refresh],
  );

  const updateCard = useCallback(
    async (
      id: string,
      patch: Partial<Pick<Card, "title" | "description" | "columnId" | "order">>,
    ) => {
      await api.updateCard(projectId, id, patch);
      await refresh();
    },
    [projectId, refresh],
  );

  const moveCardOptimistic = useCallback(
    async (cardId: string, toColumnId: string) => {
      setState((prev) => {
        if (!prev.board) return prev;
        const cards = prev.board.cards.map((c) =>
          c.id === cardId ? { ...c, columnId: toColumnId } : c,
        );
        return { ...prev, board: { ...prev.board, cards } };
      });
      try {
        await api.updateCard(projectId, cardId, { columnId: toColumnId });
      } finally {
        await refresh();
      }
    },
    [projectId, refresh],
  );

  const deleteCard = useCallback(
    async (id: string) => {
      await api.deleteCard(projectId, id);
      await refresh();
    },
    [projectId, refresh],
  );

  return {
    ...state,
    live,
    refresh,
    createColumn,
    updateColumn,
    deleteColumn,
    createCard,
    updateCard,
    moveCardOptimistic,
    deleteCard,
  };
}
