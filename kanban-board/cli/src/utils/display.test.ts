import { describe, it, expect } from "vitest";
import { cardHeadline } from "./display.js";
import type { Card } from "../types.js";

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

const card: Card = {
  id: "3f2c1a9e-5b7d-4c8e-9f01-23456789abcd",
  number: 31,
  columnId: "col-1",
  title: "Fix the thing",
  description: "",
  order: 0,
  createdAt: "2026-11-13T00:00:00.000Z",
  updatedAt: "2026-11-13T00:00:00.000Z",
};

describe("cardHeadline", () => {
  it("prefixes the ticket in brackets before the title and GUID", () => {
    expect(strip(cardHeadline(card, "kdev-31"))).toBe(
      "[kdev-31] Fix the thing (3f2c1a9e-5b7d-4c8e-9f01-23456789abcd)"
    );
  });

  it("prints the original title and GUID line without a ticket", () => {
    expect(strip(cardHeadline(card))).toBe(
      "Fix the thing (3f2c1a9e-5b7d-4c8e-9f01-23456789abcd)"
    );
  });

  it("keeps the GUID capturable from its parentheses", () => {
    const m = strip(cardHeadline(card, "kdev-31")).match(/\(([0-9a-f-]{36})\)/);
    expect(m?.[1]).toBe(card.id);
  });
});
