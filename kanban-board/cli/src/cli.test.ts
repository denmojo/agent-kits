import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js");

// Point every invocation at a port nothing listens on. These tests are about
// argument routing, not about the API: a connection error proves the action
// handler ran and got as far as the network, which is exactly the assertion
// the version collision below defeats.
const DEAD_API = { ...process.env, KANBAN_API_URL: "http://127.0.0.1:9" };

async function cli(args: string[]) {
  try {
    const { stdout, stderr } = await run("node", [ENTRY, ...args], { env: DEAD_API });
    return { stdout, stderr, code: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", code: e.code ?? 1 };
  }
}

describe("kanban --version", () => {
  it("reports the CLI version at the top level", async () => {
    const { stdout } = await cli(["--version"]);
    expect(stdout.trim()).toBe("1.0.0");
  });
});

describe("cards restore option routing", () => {
  // The regression this file exists for. `cards restore` declares its own
  // `-v, --version <seq>`, and the program declares `.version("1.0.0")`. With
  // commander's default parsing the program claims every `--version` anywhere
  // in argv, so the documented long form printed the CLI version and exited 0
  // while restoring nothing. A silent success is the worst possible failure for
  // the command that undoes a destructive edit, so this asserts the routing
  // rather than the restore itself.
  it("routes --version <seq> to the subcommand, not to the program", async () => {
    const { stdout } = await cli(["cards", "restore", "proj", "proj-1", "--version", "3"]);
    expect(stdout).not.toContain("1.0.0");
  });

  it("reaches the API layer with the long form", async () => {
    const { stdout, stderr } = await cli(["cards", "restore", "proj", "proj-1", "--version", "3"]);
    expect(stdout + stderr).toMatch(/ECONNREFUSED|fetch failed|Cannot connect/i);
  });

  it("reaches the API layer with the short form", async () => {
    const { stdout, stderr } = await cli(["cards", "restore", "proj", "proj-1", "-v", "3"]);
    expect(stdout + stderr).toMatch(/ECONNREFUSED|fetch failed|Cannot connect/i);
  });

  it("reaches the API layer with no version flag at all", async () => {
    const { stdout, stderr } = await cli(["cards", "restore", "proj", "proj-1"]);
    expect(stdout + stderr).toMatch(/ECONNREFUSED|fetch failed|Cannot connect/i);
  });
});

describe("deps and ready command routing", () => {
  it("requires --blocked-by on deps add rather than silently adding nothing", async () => {
    const { stdout, stderr, code } = await cli(["deps", "add", "proj", "proj-1"]);
    expect(code).not.toBe(0);
    expect(stdout + stderr).toMatch(/blocked-by/i);
  });

  it("reaches the API layer with deps add --blocked-by", async () => {
    const { stdout, stderr } = await cli([
      "deps",
      "add",
      "proj",
      "proj-1",
      "--blocked-by",
      "proj-2",
    ]);
    expect(stdout + stderr).toMatch(/ECONNREFUSED|fetch failed|Cannot connect/i);
  });

  it("reaches the API layer with deps remove and deps list", async () => {
    const removed = await cli([
      "deps",
      "remove",
      "proj",
      "proj-1",
      "--blocked-by",
      "proj-2",
    ]);
    expect(removed.stdout + removed.stderr).toMatch(
      /ECONNREFUSED|fetch failed|Cannot connect/i,
    );
    const listed = await cli(["deps", "list", "proj", "proj-1"]);
    expect(listed.stdout + listed.stderr).toMatch(
      /ECONNREFUSED|fetch failed|Cannot connect/i,
    );
  });

  it("routes ready flags to the subcommand and reaches the API layer", async () => {
    const { stdout, stderr } = await cli([
      "ready",
      "proj",
      "--json",
      "--pool",
      "Backlog",
      "--closed",
      "Shipped",
    ]);
    expect(stdout).not.toContain("1.0.0");
    expect(stdout + stderr).toMatch(/ECONNREFUSED|fetch failed|Cannot connect/i);
  });

  it("reaches the API layer with cards delete --force", async () => {
    const { stdout, stderr } = await cli(["cards", "delete", "proj", "proj-1", "--force"]);
    expect(stdout + stderr).toMatch(/ECONNREFUSED|fetch failed|Cannot connect/i);
  });
});

describe("cross-board move routing", () => {
  it("still requires a column for a plain within-board move", async () => {
    const { stdout, stderr, code } = await cli(["cards", "move", "proj", "proj-1"]);
    expect(code).not.toBe(0);
    expect(stdout + stderr).toMatch(/column/i);
    expect(stdout + stderr).not.toMatch(/ECONNREFUSED|fetch failed/i);
  });

  it("refuses a bare column argument alongside --to-project", async () => {
    const { stdout, stderr, code } = await cli([
      "cards",
      "move",
      "proj",
      "proj-1",
      "Done",
      "--to-project",
      "other",
    ]);
    expect(code).not.toBe(0);
    expect(stdout + stderr).toMatch(/-c/);
    expect(stdout + stderr).not.toMatch(/ECONNREFUSED|fetch failed/i);
  });

  it("reaches the API layer with --to-project alone", async () => {
    const { stdout, stderr } = await cli([
      "cards",
      "move",
      "proj",
      "proj-1",
      "--to-project",
      "other",
    ]);
    expect(stdout + stderr).toMatch(/ECONNREFUSED|fetch failed|Cannot connect/i);
  });

  it("reaches the API layer with --to-project, --column and --force", async () => {
    const { stdout, stderr } = await cli([
      "cards",
      "move",
      "proj",
      "proj-1",
      "--to-project",
      "other",
      "-c",
      "In Progress",
      "--force",
    ]);
    expect(stdout + stderr).toMatch(/ECONNREFUSED|fetch failed|Cannot connect/i);
  });

  it("keeps the plain within-board move working", async () => {
    const { stdout, stderr } = await cli([
      "cards",
      "move",
      "proj",
      "proj-1",
      "In Progress",
    ]);
    expect(stdout + stderr).toMatch(/ECONNREFUSED|fetch failed|Cannot connect/i);
  });
});
