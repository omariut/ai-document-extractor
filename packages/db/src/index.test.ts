import { describe, expect, it } from "vitest";
import { DB_PACKAGE } from "./index.js";

describe("db", () => {
  it("exists", () => {
    expect(DB_PACKAGE).toBe("@extractor/db");
  });
});
