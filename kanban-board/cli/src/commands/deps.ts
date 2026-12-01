import { Command } from "commander";
import chalk from "chalk";
import { api } from "../api.js";
import { handleError } from "../utils/errors.js";
import type { DepRef } from "../types.js";

/** One dependency line: ticket, title, and the column it is sitting in. */
function printRef(ref: DepRef): void {
  const mark = ref.closed ? chalk.green("✓") : chalk.yellow("•");
  console.log(
    ` ${mark} ${chalk.cyan(`[${ref.ticket}]`)} ${ref.title} ${chalk.dim(`(${ref.columnTitle})`)}`,
  );
}

export const depsCmd = new Command("deps").description(
  "Manage blocked-by relations between cards on one board",
);

depsCmd
  .command("add <projectId> <cardId>")
  .description("Record that a card is blocked by another card on the same board")
  .requiredOption("--blocked-by <ticket>", "Ticket id of the blocking card")
  .action(
    async (projectId: string, cardId: string, opts: { blockedBy: string }) => {
      try {
        await api.addDep(projectId, cardId, opts.blockedBy);
        console.log(
          chalk.green("✓"),
          `${chalk.cyan(cardId)} is blocked by ${chalk.cyan(opts.blockedBy)}.`,
        );
      } catch (err) {
        handleError(err);
      }
    },
  );

depsCmd
  .command("remove <projectId> <cardId>")
  .description("Drop a blocked-by relation")
  .requiredOption("--blocked-by <ticket>", "Ticket id of the blocking card")
  .action(
    async (projectId: string, cardId: string, opts: { blockedBy: string }) => {
      try {
        await api.removeDep(projectId, cardId, opts.blockedBy);
        console.log(
          chalk.green("✓"),
          `${chalk.cyan(cardId)} no longer waits on ${chalk.cyan(opts.blockedBy)}.`,
        );
      } catch (err) {
        handleError(err);
      }
    },
  );

depsCmd
  .command("list <projectId> <cardId>")
  .description("Show what a card waits on, and what waits on it")
  .action(async (projectId: string, cardId: string) => {
    try {
      const deps = await api.cardDeps(projectId, cardId);
      if (deps.blockers.length === 0 && deps.dependents.length === 0) {
        console.log(chalk.dim("No dependencies on this card."));
        return;
      }
      if (deps.blockers.length > 0) {
        const open = deps.blockers.filter((b) => !b.closed).length;
        console.log(
          chalk.bold("Blocked by:"),
          chalk.dim(`${open} open of ${deps.blockers.length}`),
        );
        deps.blockers.forEach(printRef);
      }
      if (deps.dependents.length > 0) {
        console.log(chalk.bold("Blocks:"));
        deps.dependents.forEach(printRef);
      }
    } catch (err) {
      handleError(err);
    }
  });

export const readyCmd = new Command("ready")
  .description(
    "List the claimable frontier: pool-column cards with no open blocker",
  )
  .argument("<project>", "Project slug or ID")
  .option("--json", "Emit the same set as JSON for scripts")
  .option(
    "--pool <column>",
    "Column to draw claimable work from (default: the first column)",
  )
  .option(
    "--closed <column>",
    "Column that counts a blocker as closed (default: the last column)",
  )
  .action(
    async (
      project: string,
      opts: { json?: boolean; pool?: string; closed?: string },
    ) => {
      try {
        const cards = await api.ready(project, {
          pool: opts.pool,
          closed: opts.closed,
        });
        if (opts.json) {
          console.log(JSON.stringify(cards, null, 2));
          return;
        }
        if (cards.length === 0) {
          console.log(chalk.dim("Nothing ready: every card in the pool is blocked (or the pool is empty)."));
          return;
        }
        for (const card of cards) {
          const first = card.description.split("\n", 1)[0];
          const preview =
            first.length > 60 ? `${first.slice(0, 60)}…` : first;
          console.log(
            chalk.cyan(`[${card.ticket}]`),
            chalk.bold(card.title),
            preview ? chalk.dim(`- ${preview}`) : "",
          );
        }
      } catch (err) {
        handleError(err);
      }
    },
  );
