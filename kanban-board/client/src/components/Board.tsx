import { useEffect, useState } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { ArrowLeft, CheckCircle2, Plus, RotateCcw } from "lucide-react";
import { useBoard } from "@/hooks/useBoard";
import { api, type Card as CardType, type Project } from "@/lib/api";
import { navigate } from "@/hooks/useHashRoute";
import { Button } from "@/components/ui/button";
import { Column } from "./Column";
import { CardView } from "./Card";
import { CardDialog } from "./CardDialog";
import { ColumnDialog } from "./ColumnDialog";

type Props = {
  projectId: string;
  cardRef?: string;
  onOpenSearch: () => void;
};

export function Board({ projectId, cardRef, onOpenSearch }: Props) {
  const [activeCard, setActiveCard] = useState<CardType | null>(null);
  const {
    board,
    loading,
    error,
    live,
    createColumn,
    updateColumn,
    deleteColumn,
    createCard,
    updateCard,
    deleteCard,
    moveCardOptimistic,
  } = useBoard(projectId, activeCard !== null);
  const [newColumnOpen, setNewColumnOpen] = useState(false);
  const [project, setProject] = useState<Project | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api
      .listProjects()
      .then((list) => {
        if (cancelled) return;
        setProject(list.find((p) => p.id === projectId || p.slug === projectId) ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const toggleCompletion = async () => {
    if (!project || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const updated =
        project.completedAt === null
          ? await api.completeProject(project.id)
          : await api.reopenProject(project.id);
      setProject(updated);
    } catch (e) {
      setActionError(
        e instanceof Error ? e.message : "failed to update project",
      );
    } finally {
      setBusy(false);
    }
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const handleDragStart = (event: DragStartEvent) => {
    const data = event.active.data.current as
      | { type: string; card?: CardType }
      | undefined;
    setActiveCard(data?.card ?? null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveCard(null);
    const { active, over } = event;
    if (!over || !board) return;
    const overData = over.data.current as { type: string; columnId?: string } | undefined;
    if (overData?.type !== "column" || !overData.columnId) return;

    const card = board.cards.find((c) => c.id === active.id);
    if (!card || card.columnId === overData.columnId) return;

    void moveCardOptimistic(card.id, overData.columnId);
  };

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center text-muted-foreground">
        Loading board…
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 text-destructive">
        <div>{error}</div>
        <Button variant="outline" onClick={() => navigate("/")}>
          <ArrowLeft className="h-4 w-4" />
          Back to projects
        </Button>
      </div>
    );
  }
  if (!board) return null;

  const columns = [...board.columns].sort((a, b) => a.order - b.order);

  // Open-blocker count per card. A blocker stays open until its card
  // reaches the last column -- the same positional reading `kanban ready` uses
  // by default, so the glyph here and the CLI frontier never disagree.
  const closedColumnId = columns[columns.length - 1]?.id;
  const blockedBy = (() => {
    const columnOf = new Map(board.cards.map((c) => [c.id, c.columnId]));
    const counts = new Map<string, number>();
    for (const dep of board.deps ?? []) {
      if (columnOf.get(dep.blockerId) === closedColumnId) continue;
      counts.set(dep.cardId, (counts.get(dep.cardId) ?? 0) + 1);
    }
    return counts;
  })();

  const deepCard = (() => {
    if (!cardRef || !board) return null;
    // GUID-first (mirrors the server's resolveCardId): a real card id resolves
    // before the number regex runs, so a UUID whose final segment is all digits
    // can't be mis-read as a ticket number.
    const byId = board.cards.find((c) => c.id === cardRef);
    if (byId) return byId;
    const slug = project?.slug;
    const m = cardRef.match(/^(?:.+-)?(\d+)$/);
    if (m && slug) {
      const n = Number(m[1]);
      return board.cards.find((c) => c.number === n) ?? null;
    }
    return null;
  })();

  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-center justify-between border-b bg-background px-6 py-3">
        <div className="flex items-center gap-3">
          <Button
            size="icon"
            variant="ghost"
            className="h-8 w-8"
            onClick={() => navigate("/")}
            aria-label="Back to projects"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <h1 className="text-lg font-semibold tracking-tight">
            {project?.name ?? "Kanban Board"}
          </h1>
          {project?.completedAt && (
            <span className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
              Completed
            </span>
          )}
          {/* Live-stream state, next to the board's identity: it describes this
              board, not any action. A board whose stream has died looks exactly
              like a board where nothing has happened, which is what made the
              staleness bug so hard to notice. Say which one it is. */}
          <span
            data-live={live}
            title={
              live === "live"
                ? "Live updates connected"
                : "Live updates interrupted; reconnecting"
            }
            className={`flex items-center gap-1.5 text-xs ${
              live === "live" ? "text-muted-foreground" : "text-amber-600"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                live === "live" ? "bg-emerald-500" : "bg-amber-500 animate-pulse"
              }`}
            />
            {live === "live" ? "Live" : "Reconnecting"}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {actionError && (
            <span className="text-xs text-destructive">{actionError}</span>
          )}
          <button
            type="button"
            onClick={onOpenSearch}
            className="rounded border px-2 py-1 text-sm text-muted-foreground"
          >
            Search
          </button>
          {project && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void toggleCompletion()}
              disabled={busy}
            >
              {project.completedAt === null ? (
                <>
                  <CheckCircle2 className="h-4 w-4" />
                  Complete project
                </>
              ) : (
                <>
                  <RotateCcw className="h-4 w-4" />
                  Reopen project
                </>
              )}
            </Button>
          )}
          <Button size="sm" onClick={() => setNewColumnOpen(true)}>
            <Plus className="h-4 w-4" />
            Add column
          </Button>
        </div>
      </header>

      <DndContext
        sensors={sensors}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setActiveCard(null)}
      >
        <div className="flex-1 overflow-x-auto overflow-y-hidden p-6">
          <div className="flex h-full gap-4 items-stretch">
            {columns.map((col) => (
              <Column
                key={col.id}
                projectId={projectId}
                column={col}
                cards={board.cards.filter((c) => c.columnId === col.id)}
                onCreateCard={createCard}
                onUpdateCard={updateCard}
                onDeleteCard={deleteCard}
                columnCount={columns.length}
                onUpdateColumn={updateColumn}
                onDeleteColumn={deleteColumn}
                slug={project?.slug}
                blockedBy={blockedBy}
              />
            ))}
            {columns.length === 0 && (
              <div className="text-sm text-muted-foreground">
                No columns yet. Click "Add column" to get started.
              </div>
            )}
          </div>
        </div>
        <DragOverlay dropAnimation={null}>
          {activeCard ? (
            <div className="w-72">
              <CardView card={activeCard} overlay />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <ColumnDialog
        open={newColumnOpen}
        onOpenChange={setNewColumnOpen}
        mode="create"
        columnCount={columns.length}
        onSubmit={({ title, order }) => createColumn(title, order)}
      />

      <CardDialog
        open={deepCard !== null}
        onOpenChange={(open) => { if (!open) navigate(`/projects/${projectId}`); }}
        mode="edit"
        projectId={projectId}
        cardId={deepCard?.id}
        ticketId={
          project?.slug && deepCard ? `${project.slug}-${deepCard.number}` : undefined
        }
        initialTitle={deepCard?.title ?? ""}
        initialDescription={deepCard?.description ?? ""}
        onSubmit={async (title, description) => {
          if (deepCard) await updateCard(deepCard.id, { title, description });
        }}
        onDelete={async () => {
          if (deepCard) { await deleteCard(deepCard.id); navigate(`/projects/${projectId}`); }
        }}
      />
    </div>
  );
}
