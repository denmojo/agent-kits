import { describe, expect, it } from "vitest";
import { toMatchQuery } from "./rank.js";

describe("toMatchQuery", () => {
  it("quotes each token and appends a prefix wildcard", () => {
    expect(toMatchQuery("backup sqlite")).toBe('"backup"* "sqlite"*');
  });

  it("strips FTS5 syntax so user input cannot be a query injection", () => {
    expect(toMatchQuery('kdev-12 OR "foo*')).toBe('"kdev"* "12"* "OR"* "foo"*');
  });

  it("returns null when nothing searchable survives", () => {
    expect(toMatchQuery("   -*- ")).toBeNull();
  });
});
