import { Command } from "commander";
import chalk from "chalk";
import { api } from "../api.js";
import { SNIPPET_MARK_END, SNIPPET_MARK_START } from "../types.js";
import { handleError } from "../utils/errors.js";

// A lexical hit's snippet arrives with each matched term wrapped in the
// SNIPPET_MARK bytes; render those spans highlighted and the rest dim.
function renderSnippet(snippet: string): string {
  return snippet
    .split(SNIPPET_MARK_START)
    .map((seg, i) => {
      if (i === 0) return chalk.dim(seg);
      const cut = seg.indexOf(SNIPPET_MARK_END);
      if (cut === -1) return chalk.dim(seg);
      return chalk.yellow(seg.slice(0, cut)) + chalk.dim(seg.slice(cut + 1));
    })
    .join("");
}

export const searchCmd = new Command("search")
  .description("Search cards across every board (keyword match on title and description)")
  .argument("<query...>", "Search terms")
  .option("-p, --project <slug>", "Restrict to one project")
  .option("-l, --limit <n>", "Maximum hits (default 20)")
  .option("-s, --since <date>", "Only cards updated on or after this ISO date")
  .action(
    async (
      query: string[],
      opts: { project?: string; limit?: string; since?: string },
    ) => {
      try {
        const res = await api.search({
          q: query.join(" "),
          project: opts.project,
          since: opts.since,
          limit: opts.limit ? Number(opts.limit) : undefined,
        });

        if (res.hits.length === 0) {
          console.log(chalk.dim("no matches"));
          return;
        }

        for (const hit of res.hits) {
          console.log(
            `${chalk.cyan(`[${hit.ticket}]`)} ${chalk.bold(hit.title)} ` +
              chalk.dim(`(${hit.projectName} / ${hit.columnTitle})`),
          );
          if (hit.snippet) console.log(`  ${renderSnippet(hit.snippet)}`);
        }
      } catch (err) {
        handleError(err);
      }
    },
  );
