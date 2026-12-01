import { Command } from "commander";
import chalk from "chalk";
import { api } from "../api.js";
import { handleError } from "../utils/errors.js";
import { listColumns, resolveColumnId } from "../utils/columns.js";

function printColumn(col: { id: string; title: string; order: number }): void {
  console.log(
    chalk.bold(col.title),
    chalk.dim(`(${col.id}) order=${col.order}`)
  );
}

export const columnsCmd = new Command("columns").description("Manage columns");

// One fixed-width line per column, board order, id first so `awk '{print $1}'`
// works and the title (which may contain spaces) can run to end of line.
columnsCmd
  .command("list <projectId>")
  .description("List a project's columns with their ids and card counts")
  .action(async (projectId: string) => {
    try {
      const cols = await listColumns(projectId);
      if (cols.length === 0) {
        console.log(chalk.dim("No columns in this board."));
        return;
      }
      const idWidth = Math.max(2, ...cols.map((c) => c.id.length));
      console.log(
        chalk.cyan(
          `${"ID".padEnd(idWidth)}  ${"CARDS".padStart(5)}  TITLE`
        )
      );
      for (const col of cols) {
        console.log(
          `${col.id.padEnd(idWidth)}  ${String(col.cardCount).padStart(5)}  ${col.title}`
        );
      }
    } catch (err) {
      handleError(err);
    }
  });

columnsCmd
  .command("create <projectId> <title>")
  .description("Create a new column")
  .option(
    "-p, --position <n>",
    "0-based position to insert at (default: append to the end)"
  )
  .action(
    async (
      projectId: string,
      title: string,
      opts: { position?: string }
    ) => {
      try {
        const position =
          opts.position !== undefined ? Number(opts.position) : undefined;
        if (
          position !== undefined &&
          (!Number.isInteger(position) || position < 0)
        ) {
          throw new Error("--position must be a non-negative integer");
        }
        const col = await api.createColumn(projectId, title, position);
        console.log(chalk.green("Column created:"));
        printColumn(col);
      } catch (err) {
        handleError(err);
      }
    }
  );

columnsCmd
  .command("rename <projectId> <column> <title>")
  .description("Rename a column (column: id or current title)")
  .action(async (projectId: string, column: string, title: string) => {
    try {
      const columnId = await resolveColumnId(projectId, column);
      const col = await api.renameColumn(projectId, columnId, title);
      console.log(chalk.green("Column renamed:"));
      printColumn(col);
    } catch (err) {
      handleError(err);
    }
  });

columnsCmd
  .command("move <projectId> <column> <position>")
  .description(
    "Reorder a column to a 0-based board position (column: id or title)"
  )
  .action(async (projectId: string, column: string, position: string) => {
    try {
      const order = Number(position);
      if (!Number.isInteger(order) || order < 0) {
        throw new Error("<position> must be a non-negative integer");
      }
      const columnId = await resolveColumnId(projectId, column);
      const col = await api.moveColumn(projectId, columnId, order);
      console.log(chalk.green("Column moved:"));
      printColumn(col);
    } catch (err) {
      handleError(err);
    }
  });

columnsCmd
  .command("delete <projectId> <column>")
  .description("Delete a column and all its cards (column: id or title)")
  .action(async (projectId: string, column: string) => {
    try {
      const columnId = await resolveColumnId(projectId, column);
      await api.deleteColumn(projectId, columnId);
      console.log(chalk.green("✓"), "Column deleted.");
    } catch (err) {
      handleError(err);
    }
  });
