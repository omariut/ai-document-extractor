import { describe, expect, it } from "vitest";
import type { FieldToExtract } from "./index.js";

describe("extraction", () => {
  it("describes a field to extract", () => {
    const field: FieldToExtract = { fieldKey: "total_amount", label: "Total", dataType: "money" };
    expect(field.dataType).toBe("money");
  });
});
