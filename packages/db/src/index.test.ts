import { describe, expect, it } from "vitest";
import { ChangeKind, ExtractionStatus, ReviewAction, createPrisma } from "./index.js";

describe("db", () => {
  it("exposes the enums from ARCHITECTURE.md §3.2", () => {
    expect(Object.values(ExtractionStatus)).toEqual([
      "queued",
      "extracting",
      "extracted",
      "failed",
      "superseded",
    ]);
    expect(Object.values(ChangeKind)).toEqual(["new", "unchanged", "changed"]);
    expect(Object.values(ReviewAction)).toEqual(["approve", "correct"]);
  });

  it("creates a client without connecting", () => {
    const prisma = createPrisma("postgres://u:p@127.0.0.1:1/none");
    expect(typeof prisma.$disconnect).toBe("function");
  });
});
