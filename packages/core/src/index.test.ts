import { describe, expect, it } from "vitest";
import { isDataType } from "./index.js";

describe("isDataType", () => {
  it("accepts known data types and rejects others", () => {
    expect(isDataType("money")).toBe(true);
    expect(isDataType("address")).toBe(false);
  });
});
