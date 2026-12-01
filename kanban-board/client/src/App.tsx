import { useCallback, useEffect, useState } from "react";
import { Board } from "./components/Board";
import { Projects } from "./components/Projects";
import { SearchPalette } from "./components/SearchPalette";
import { useHashRoute } from "./hooks/useHashRoute";

export function App() {
  const route = useHashRoute();
  const [searchOpen, setSearchOpen] = useState(false);
  const openSearch = useCallback(() => setSearchOpen(true), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable === true;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }
      // Bare "/" opens search too, but only when the user is not already typing
      // into a card title or description.
      if (e.key === "/" && !typing) {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <SearchPalette
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        projectSlug={route.name === "board" ? route.projectId : undefined}
      />
      {route.name === "board" ? (
        <Board
          projectId={route.projectId}
          cardRef={route.cardRef}
          onOpenSearch={openSearch}
        />
      ) : (
        <Projects onOpenSearch={openSearch} />
      )}
    </>
  );
}
