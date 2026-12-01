import { Command } from "commander";
import chalk from "chalk";
import { api } from "../api.js";
import { handleError } from "../utils/errors.js";
import { resolveColumnId } from "../utils/columns.js";
import { cardHeadline } from "../utils/display.js";
import type { Card, CardDetail, DepRef } from "../types.js";

function printCard(card: Card, ticket?: string): void {
  console.log(cardHeadline(card, ticket));
  if (card.description) console.log(chalk.dim("  " + card.description));
  console.log(chalk.dim(`  column=${card.columnId} order=${card.order}`));
}

export const cardsCmd = new Command("cards").description("Manage cards");

cardsCmd
  .command("show <projectId> <cardId>")
  .description("Show one card in full (untruncated description)")
  .action(async (projectId: string, cardId: string) => {
    try {
      const card = await api.getCard(projectId, cardId);
      console.log(chalk.cyan(`[${card.ticket}]`), chalk.bold(card.title));
      console.log(
        chalk.dim("Column:"),
        `${card.columnTitle ?? "(unknown)"} (order ${card.order})`
      );
      console.log(chalk.dim("Created:"), card.createdAt);
      console.log(chalk.dim("Updated:"), card.updatedAt);
      console.log(chalk.dim("GUID:"), card.id);
      printDeps(card);
      console.log(chalk.dim("Description:"));
      console.log(card.description ? card.description : chalk.dim("(none)"));
    } catch (err) {
      handleError(err);
    }
  });

/** Blocked-by relations on a card, printed only when it has any. */
function printDeps(card: CardDetail): void {
  const line = (ref: DepRef) =>
    `${ref.closed ? chalk.green("✓") : chalk.yellow("•")} ${chalk.cyan(`[${ref.ticket}]`)} ${ref.title} ${chalk.dim(`(${ref.columnTitle})`)}`;
  if (card.blockers?.length) {
    const open = card.blockers.filter((b) => !b.closed).length;
    console.log(
      chalk.dim("Blocked by:"),
      open === 0 ? chalk.green("all clear") : chalk.yellow(`${open} open`),
    );
    for (const ref of card.blockers) console.log("  " + line(ref));
  }
  if (card.dependents?.length) {
    console.log(chalk.dim("Blocks:"));
    for (const ref of card.dependents) console.log("  " + line(ref));
  }
}

cardsCmd
  .command("create <projectId> <column> <title> [description]")
  .description("Create a new card (column: id or title)")
  .action(
    async (
      projectId: string,
      column: string,
      title: string,
      description?: string
    ) => {
      try {
        const columnId = await resolveColumnId(projectId, column);
        const card = await api.createCard(
          projectId,
          columnId,
          title,
          description
        );
        // The create already succeeded: a failed lookup only drops the ticket,
        // never reports an error, or the user would retry and make a duplicate.
        let ticket: string | undefined;
        try {
          ticket = (await api.getCard(projectId, card.id)).ticket;
        } catch {
          ticket = undefined;
        }
        console.log(chalk.green("Card created:"));
        printCard(card, ticket);
      } catch (err) {
        handleError(err);
      }
    }
  );

cardsCmd
  .command("update <projectId> <cardId>")
  .description("Update a card's title, description, or column")
  .option("-t, --title <title>", "New title")
  .option("-d, --description <description>", "New description")
  .option("-c, --column <column>", "Move to column (id or title)")
  .option("-o, --order <number>", "Set order within column", parseInt)
  .option(
    "--force",
    "Override the engine guard that refuses to blank a non-empty description"
  )
  .action(
    async (
      projectId: string,
      cardId: string,
      opts: {
        title?: string;
        description?: string;
        column?: string;
        order?: number;
        force?: boolean;
      }
    ) => {
      try {
        const patch: Parameters<typeof api.updateCard>[2] = {};
        if (opts.title !== undefined) patch.title = opts.title;
        if (opts.description !== undefined) patch.description = opts.description;
        if (opts.column !== undefined)
          patch.columnId = await resolveColumnId(projectId, opts.column);
        if (opts.order !== undefined) patch.order = opts.order;
        if (opts.force) patch.force = true;

        const card = await api.updateCard(projectId, cardId, patch);
        console.log(chalk.green("Card updated:"));
        printCard(card);
      } catch (err) {
        handleError(err);
      }
    }
  );

cardsCmd
  .command("move <projectId> <cardId> [column]")
  .description(
    "Move a card to a different column, or to another board with --to-project"
  )
  .option(
    "--to-project <slug>",
    "Move the card to another board; its ticket id changes"
  )
  .option(
    "-c, --column <column>",
    "Column on the target board (id or title; default: its first column)"
  )
  .option(
    "--force",
    "Move even while dependency relations exist, dropping them"
  )
  .action(
    async (
      projectId: string,
      cardId: string,
      column: string | undefined,
      opts: { toProject?: string; column?: string; force?: boolean }
    ) => {
      try {
        if (opts.toProject) {
          // The bare column argument names a column on the *source* board, so
          // reading it as one on the target would silently move the card
          // somewhere the caller never named. Refuse rather than guess.
          if (column) {
            throw new Error(
              `With --to-project, name the target column with -c/--column. A bare column argument ("${column}") reads against the source board.`
            );
          }
          const result = await api.transferCard(
            projectId,
            cardId,
            opts.toProject,
            opts.column,
            opts.force === true
          );
          console.log(chalk.green("Card moved to another board:"));
          console.log(
            `  ${chalk.cyan(result.from.ticket)} -> ${chalk.cyan(result.to.ticket)} ${chalk.dim(`(${result.to.columnTitle})`)}`
          );
          if (result.droppedDeps > 0) {
            console.log(
              chalk.yellow(
                `  dropped ${result.droppedDeps} dependency relation(s) that could not cross boards`
              )
            );
          }
          return;
        }
        if (!column) {
          throw new Error(
            "Name the column to move into, or pass --to-project to move the card to another board."
          );
        }
        const columnId = await resolveColumnId(projectId, column);
        const card = await api.updateCard(projectId, cardId, { columnId });
        console.log(chalk.green("Card moved:"));
        printCard(card);
      } catch (err) {
        handleError(err);
      }
    }
  );

cardsCmd
  .command("history <projectId> <cardId>")
  .description("Show event history for a single card (newest first)")
  .action(async (projectId: string, cardId: string) => {
    try {
      const events = await api.cardHistory(projectId, cardId);
      if (events.length === 0) {
        console.log(chalk.dim("No events."));
        return;
      }
      for (const e of events) {
        const ts = chalk.dim(e.at);
        const type = chalk.bold(e.type);
        console.log(`${ts}  ${type}  ${JSON.stringify(e.data)}`);
      }
    } catch (err) {
      handleError(err);
    }
  });

function printDetail(card: CardDetail): void {
  console.log(chalk.cyan(`[${card.ticket}]`), chalk.bold(card.title));
  console.log(
    chalk.dim("Column:"),
    `${card.columnTitle ?? "(unknown)"} (order ${card.order})`
  );
  console.log(chalk.dim("Description:"));
  console.log(card.description ? card.description : chalk.dim("(none)"));
}

cardsCmd
  .command("versions <projectId> <cardId>")
  .description(
    "List a card's saved before-images (newest first), including deleted cards"
  )
  .action(async (projectId: string, cardId: string) => {
    try {
      const versions = await api.cardVersions(projectId, cardId);
      if (versions.length === 0) {
        console.log(chalk.dim("No saved versions (card has never been changed)."));
        return;
      }
      for (const v of versions) {
        const first = v.description.split("\n", 1)[0];
        const preview =
          first.length > 60 ? `${first.slice(0, 60)}…` : first || "(empty)";
        console.log(
          chalk.cyan(`#${v.seq}`),
          chalk.dim(v.at),
          chalk.bold(v.op),
          v.title,
          chalk.dim(`desc[${v.description.length}]: ${preview}`)
        );
      }
      console.log(
        chalk.dim(
          "Restore one with: kanban cards restore <projectId> <cardId> --version <n>"
        )
      );
    } catch (err) {
      handleError(err);
    }
  });

cardsCmd
  .command("restore <projectId> <cardId>")
  .description(
    "Restore a card's title+description from a before-image (default: latest); resurrects deleted cards"
  )
  .option(
    "-v, --version <seq>",
    "Version number from `cards versions` (default: latest)",
    parseInt
  )
  .action(
    async (projectId: string, cardId: string, opts: { version?: number }) => {
      try {
        const card = await api.restoreCard(projectId, cardId, opts.version);
        console.log(chalk.green("Card restored:"));
        printDetail(card);
      } catch (err) {
        handleError(err);
      }
    }
  );

cardsCmd
  .command("delete <projectId> <cardId>")
  .description("Delete a card")
  .option(
    "--force",
    "Delete even while other cards depend on this one, dropping those relations",
  )
  .action(async (projectId: string, cardId: string, opts: { force?: boolean }) => {
    try {
      await api.deleteCard(projectId, cardId, opts.force === true);
      console.log(chalk.green("✓"), "Card deleted.");
    } catch (err) {
      handleError(err);
    }
  });
