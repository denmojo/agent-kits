import { Command } from "commander";
import { api } from "../api.js";
import { handleError } from "../utils/errors.js";
import { printBoard } from "../utils/display.js";

export const boardCmd = new Command("board")
  .description("Show the board for a project")
  .argument("<project>", "Project slug or ID")
  .option("--ids", "Print each column's id under its header")
  .action(async (project: string, opts: { ids?: boolean }) => {
    try {
      const [board, projects] = await Promise.all([
        api.getBoard(project),
        api.listProjects(),
      ]);
      const found = projects.find((p) => p.slug === project || p.id === project);
      printBoard(board, found?.name, found?.slug, opts.ids);
    } catch (err) {
      handleError(err);
    }
  });
