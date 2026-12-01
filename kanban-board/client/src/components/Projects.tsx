import { useCallback, useEffect, useState } from "react";
import {
  ArrowUpDown,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { api, type Project, type ProjectSummary } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { relativeTime } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { navigate } from "@/hooks/useHashRoute";

type DialogState =
  | { mode: "closed" }
  | { mode: "create" }
  | { mode: "edit"; project: Project };

const SORTS = {
  modified: "Last modified",
  created: "Created",
  az: "Name A-Z",
  za: "Name Z-A",
} as const;

type SortKey = keyof typeof SORTS;

const SORT_STORAGE_KEY = "kanban.projectSort";

function isSortKey(v: string | null): v is SortKey {
  return v !== null && v in SORTS;
}

function loadSort(): SortKey {
  const saved = localStorage.getItem(SORT_STORAGE_KEY);
  return isSortKey(saved) ? saved : "modified";
}

// Both date sorts put the most recent first; the name sorts are case-insensitive.
function compareProjects(sort: SortKey) {
  return (a: ProjectSummary, b: ProjectSummary): number => {
    switch (sort) {
      case "modified":
        return b.lastModified.localeCompare(a.lastModified);
      case "created":
        return b.createdAt.localeCompare(a.createdAt);
      case "az":
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      case "za":
        return b.name.localeCompare(a.name, undefined, { sensitivity: "base" });
    }
  };
}

type ProjectsProps = {
  onOpenSearch: () => void;
};

export function Projects({ onOpenSearch }: ProjectsProps) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>({ mode: "closed" });
  const [showCompleted, setShowCompleted] = useState(false);
  const [sort, setSort] = useState<SortKey>(loadSort);

  const refresh = useCallback(async () => {
    try {
      setProjects(await api.listProjects());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "failed to load projects");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Live updates: refresh the tiles on ANY change pulse. Project-level changes
  // (create/rename/complete/reopen/delete) obviously move the tiles, but so does
  // card and column work on some other screen: it bumps that
  // project's last-modified time and can reorder the grid. The list fetch is
  // cheap, so we don't try to be clever about which pulse matters.
  useEffect(() => {
    const es = new EventSource("/api/events");
    es.onmessage = () => void refresh();
    es.onerror = () => {};
    return () => es.close();
  }, [refresh]);

  const handleDelete = async (project: Project) => {
    const ok = window.confirm(
      `Delete project "${project.name}" and its board?`,
    );
    if (!ok) return;
    await api.deleteProject(project.id);
    await refresh();
  };

  const handleComplete = async (project: Project) => {
    await api.completeProject(project.id);
    await refresh();
  };

  const handleReopen = async (project: Project) => {
    await api.reopenProject(project.id);
    await refresh();
  };

  const changeSort = (next: SortKey) => {
    setSort(next);
    localStorage.setItem(SORT_STORAGE_KEY, next);
  };

  const ordered = [...(projects ?? [])].sort(compareProjects(sort));
  const active = ordered.filter((p) => p.completedAt === null);
  const completed = ordered.filter((p) => p.completedAt !== null);

  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-center justify-between border-b bg-background px-6 py-3">
        <h1 className="text-lg font-semibold tracking-tight">Projects</h1>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenSearch}
            className="rounded border px-2 py-1 text-sm text-muted-foreground"
          >
            Search
          </button>
          <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <ArrowUpDown className="h-3.5 w-3.5" />
            <span className="sr-only sm:not-sr-only">Sort</span>
            <select
              className="h-8 rounded-md border bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              value={sort}
              onChange={(e) => changeSort(e.target.value as SortKey)}
              aria-label="Sort projects"
            >
              {Object.entries(SORTS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <Button size="sm" onClick={() => setDialog({ mode: "create" })}>
            <Plus className="h-4 w-4" />
            New project
          </Button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        {error && (
          <div className="mb-4 text-sm text-destructive">{error}</div>
        )}
        {projects === null ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : active.length === 0 && completed.length === 0 ? (
          <div className="text-sm text-muted-foreground">
            No projects yet. Click "New project" to create your first board.
          </div>
        ) : (
          <>
            {active.length === 0 ? (
              <div className="text-sm text-muted-foreground">
                No active projects.
              </div>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {active.map((p) => (
                  <ProjectItem
                    key={p.id}
                    project={p}
                    onOpen={() => navigate(`/projects/${p.slug}`)}
                    onEdit={() => setDialog({ mode: "edit", project: p })}
                    onDelete={() => void handleDelete(p)}
                    onComplete={() => void handleComplete(p)}
                  />
                ))}
              </ul>
            )}

            {completed.length > 0 && (
              <div className="mt-8">
                <button
                  className="flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground"
                  onClick={() => setShowCompleted((v) => !v)}
                >
                  {showCompleted ? (
                    <ChevronDown className="h-4 w-4" />
                  ) : (
                    <ChevronRight className="h-4 w-4" />
                  )}
                  Completed ({completed.length})
                </button>
                {showCompleted && (
                  <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {completed.map((p) => (
                      <ProjectItem
                        key={p.id}
                        project={p}
                        onOpen={() => navigate(`/projects/${p.slug}`)}
                        onEdit={() => setDialog({ mode: "edit", project: p })}
                        onDelete={() => void handleDelete(p)}
                        onReopen={() => void handleReopen(p)}
                      />
                    ))}
                  </ul>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <ProjectDialog
        state={dialog}
        onOpenChange={(open) => !open && setDialog({ mode: "closed" })}
        onSubmit={async (name, slug) => {
          if (dialog.mode === "create") {
            await api.createProject(name, slug);
          } else if (dialog.mode === "edit") {
            await api.renameProject(dialog.project.id, name);
          }
          await refresh();
        }}
      />
    </div>
  );
}

type ProjectItemProps = {
  project: ProjectSummary;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onComplete?: () => void;
  onReopen?: () => void;
};

function ProjectItem({
  project,
  onOpen,
  onEdit,
  onDelete,
  onComplete,
  onReopen,
}: ProjectItemProps) {
  const isCompleted = project.completedAt !== null;
  // The tile shows one coarse line; the hover tooltip carries the precise
  // timestamps, including the creation date the subtitle no longer spends a
  // line on.
  const tooltip = [
    `Updated ${new Date(project.lastModified).toLocaleString()}`,
    `Created ${new Date(project.createdAt).toLocaleString()}`,
    isCompleted
      ? `Completed ${new Date(project.completedAt!).toLocaleString()}`
      : null,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <li
      className={`group relative flex items-center justify-between rounded-lg border p-4 transition-colors ${
        isCompleted
          ? "bg-muted/20 opacity-60 hover:opacity-100"
          : "bg-muted/40 hover:bg-muted"
      }`}
    >
      <button className="flex-1 text-left" onClick={onOpen}>
        <div
          className={`font-semibold tracking-tight ${
            isCompleted ? "text-muted-foreground" : ""
          }`}
        >
          {project.name}
        </div>
        <div className="text-xs text-muted-foreground" title={tooltip}>
          {isCompleted
            ? `Completed ${new Date(project.completedAt!).toLocaleDateString()}`
            : `Updated ${relativeTime(project.lastModified)}`}
        </div>
      </button>
      <span className="ml-3 shrink-0 rounded bg-muted-foreground/10 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground transition-opacity group-hover:opacity-0">
        {project.slug}
      </span>
      <div className="absolute right-4 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
        {onComplete && (
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            onClick={(e) => {
              e.stopPropagation();
              onComplete();
            }}
            aria-label="Mark project completed"
            title="Mark completed"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
          </Button>
        )}
        {onReopen && (
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            onClick={(e) => {
              e.stopPropagation();
              onReopen();
            }}
            aria-label="Reopen project"
            title="Reopen"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
        )}
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7"
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
          aria-label="Rename project"
        >
          <Pencil className="h-3.5 w-3.5" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 text-destructive hover:text-destructive"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          aria-label="Delete project"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    </li>
  );
}

type ProjectDialogProps = {
  state: DialogState;
  onOpenChange: (open: boolean) => void;
  onSubmit: (name: string, slug: string) => Promise<void>;
};

function ProjectDialog({ state, onOpenChange, onSubmit }: ProjectDialogProps) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (state.mode === "edit") { setName(state.project.name); setSlug(""); }
    else if (state.mode === "create") { setName(""); setSlug(""); }
  }, [state]);

  const isCreate = state.mode === "create";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (isCreate && !slug.trim()) return;
    setSubmitting(true);
    try {
      await onSubmit(name.trim(), slug.trim());
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={state.mode !== "closed"} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {isCreate ? "New project" : "Rename project"}
          </DialogTitle>
          <DialogDescription>
            {isCreate
              ? "Each project has its own isolated kanban board."
              : "Update the project name."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="grid gap-4">
          <div className="grid gap-2">
            <label className="text-sm font-medium" htmlFor="project-name">
              Name
            </label>
            <Input
              id="project-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              required
            />
          </div>
          {isCreate && (
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor="project-slug">
                Slug (URL id, e.g. kdev)
              </label>
              <Input
                id="project-slug"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                required
              />
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={submitting || !name.trim() || (isCreate && !slug.trim())}>
              {isCreate ? "Create" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
