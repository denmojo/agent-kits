#!/usr/bin/env node
import { program } from "commander";
import { projectsCmd } from "./commands/projects.js";
import { boardCmd } from "./commands/board.js";
import { columnsCmd } from "./commands/columns.js";
import { cardsCmd } from "./commands/cards.js";
import { depsCmd, readyCmd } from "./commands/deps.js";
import { historyCmd } from "./commands/history.js";
import { searchCmd } from "./commands/search.js";

program
  .name("kanban")
  .description("CLI for the Kanban board API")
  // Options after a subcommand name belong to that subcommand.
  // Without this, commander lets the program claim any `--version` anywhere in
  // argv, so `cards restore <p> <c> --version 3` printed this string and exited
  // 0 while restoring nothing: a silent no-op on the one command that undoes a
  // destructive edit. The short `-v` form was unaffected and worked all along,
  // which is why the fault looked intermittent. Program-level flags now have to
  // precede the subcommand, which is where they were always written anyway.
  .enablePositionalOptions()
  .version("1.0.0")
  .addCommand(projectsCmd)
  .addCommand(boardCmd)
  .addCommand(columnsCmd)
  .addCommand(cardsCmd)
  .addCommand(depsCmd)
  .addCommand(readyCmd)
  .addCommand(historyCmd)
  .addCommand(searchCmd);

program.parse();
