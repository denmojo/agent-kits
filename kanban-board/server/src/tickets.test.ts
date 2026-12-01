import { describe, expect, it } from "vitest";
import { formatTicket, parseTicketNumber } from "./tickets.js";

describe("formatTicket", () => {
  it("joins slug and number", () => {
    expect(formatTicket("kdev", 7)).toBe("kdev-7");
  });
});

describe("parseTicketNumber", () => {
  it("parses a bare number", () => {
    expect(parseTicketNumber("kdev", "7")).toBe(7);
  });

  it("parses an exact ticket id", () => {
    expect(parseTicketNumber("kdev", "kdev-7")).toBe(7);
  });

  it("parses a ticket id whose slug itself contains a dash", () => {
    expect(parseTicketNumber("my-proj", "my-proj-12")).toBe(12);
  });

  it("rejects a wrong-project prefix", () => {
    expect(parseTicketNumber("kdev", "mshop-7")).toBeNull();
  });

  it("rejects a non-ticket string", () => {
    expect(parseTicketNumber("kdev", "not-a-ticket")).toBeNull();
    expect(parseTicketNumber("kdev", "kdev-")).toBeNull();
    expect(parseTicketNumber("kdev", "")).toBeNull();
  });
});
