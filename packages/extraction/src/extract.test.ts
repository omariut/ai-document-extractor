import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildPrompt,
  costUsd,
  createAnthropicProvider,
  DEFAULT_MODEL,
  extract,
  ExtractionError,
  fakeProvider,
  parsePdf,
  type FieldToExtract,
} from "./index.js";

const INVOICE_PDF = resolve(import.meta.dirname, "../../../fixtures/documents/invoice-001.pdf");

const invoiceFields: FieldToExtract[] = [
  { fieldKey: "total_amount", label: "Total amount", dataType: "money", position: 4 },
  { fieldKey: "invoice_number", label: "Invoice number", dataType: "string", position: 0 },
  { fieldKey: "issue_date", label: "Issue date", dataType: "date", position: 1, hint: "The date printed as Issue Date" },
];

const answer = (value: string, evidence: string, reason = "") => ({
  value,
  evidence,
  not_found_reason: reason,
});

async function expectExtractionError(promise: Promise<unknown>): Promise<ExtractionError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ExtractionError);
  return error as ExtractionError;
}

describe("buildPrompt", () => {
  const text = "Invoice Number: INV-1\n  Total Due: $5.00  ";
  const prompt = buildPrompt("invoice", invoiceFields, text);

  it("lists fields in position order with their format lines", () => {
    const keys = [...prompt.user.matchAll(/field_key: (\w+)/g)].map((m) => m[1]);
    expect(keys).toEqual(["invoice_number", "issue_date", "total_amount"]);
    expect(prompt.user).toContain(
      "format: amount with no symbols or separators, then the ISO-4217 currency code, e.g. 1250.00 USD",
    );
    expect(prompt.user).toContain("format: ISO date YYYY-MM-DD, e.g. 2026-03-01");
  });

  it("adds a hint line only for fields that have one", () => {
    expect(prompt.user.match(/hint:/g)).toHaveLength(1);
    expect(prompt.user).toContain("  hint: The date printed as Issue Date");
  });

  it("puts the document text unchanged between the tags, after the fields", () => {
    expect(prompt.user.endsWith(`<document>\n${text}\n</document>`)).toBe(true);
  });

  it("requires every field in the schema and rejects extra or missing ones", () => {
    const full = {
      invoice_number: answer("INV-1", "Invoice Number: INV-1"),
      issue_date: answer("", "", "Not stated."),
      total_amount: answer("5.00 USD", "Total Due: $5.00"),
    };
    expect(prompt.schema.safeParse(full).success).toBe(true);
    const { total_amount: _dropped, ...missing } = full;
    expect(prompt.schema.safeParse(missing).success).toBe(false);
    expect(prompt.schema.safeParse({ ...full, extra: answer("x", "x") }).success).toBe(false);
  });
});

describe("extract", () => {
  const text = "Invoice Number: INV-1\nIssue Date: 2025-09-14\nTotal Due:   $5,230.29";

  it("keeps verified values, turns an invented quote into a gap, and records the call", async () => {
    const provider = fakeProvider({
      text: JSON.stringify({
        invoice_number: answer("INV-1", "Invoice Number: INV-1"),
        issue_date: answer("2025-09-14", "Issued on 2025-09-14"),
        total_amount: answer("5230.29 USD", "Total Due: $5,230.29"),
      }),
      inputTokens: 2000,
      outputTokens: 300,
    });
    const result = await extract({ documentType: "invoice", fields: invoiceFields, text, provider });

    expect(result.fields.map((f) => f.fieldKey)).toEqual(["invoice_number", "issue_date", "total_amount"]);
    expect(result.fields[0]).toMatchObject({ kind: "value", value: "INV-1", evidenceStart: 0, evidenceEnd: 21 });
    expect(result.fields[1]).toMatchObject({
      kind: "gap",
      gapReason: "evidence_not_in_text",
      evidence: "Issued on 2025-09-14",
    });
    const total = result.fields[2];
    expect(total?.kind).toBe("value");
    if (total?.kind === "value") {
      expect(text.slice(total.evidenceStart, total.evidenceEnd)).toBe("Total Due:   $5,230.29");
    }

    expect(result.call).toMatchObject({
      model: "claude-sonnet-5-5",
      error: null,
      inputTokens: 2000,
      outputTokens: 300,
      costUsd: (2000 * 2 + 300 * 10) / 1_000_000,
    });
    expect(result.call.prompt.user).toContain("<document>");
    expect(result.call.prompt.schema).toMatchObject({ type: "object", required: expect.any(Array) });
    expect(result.call.rawResponse).toBeTruthy();
  });

  it("turns an empty answer into a not_found gap with the model's reason", async () => {
    const provider = fakeProvider({
      text: JSON.stringify({
        invoice_number: answer("", "", "No invoice number is printed."),
        issue_date: answer("", "", ""),
        total_amount: answer("", "", "No total."),
      }),
    });
    const result = await extract({ documentType: "invoice", fields: invoiceFields, text, provider });
    expect(result.fields[0]).toEqual({
      fieldKey: "invoice_number",
      kind: "gap",
      gapReason: "not_found",
      detail: "No invoice number is printed.",
      evidence: null,
    });
  });

  it("fails with text_too_long before calling the model", async () => {
    const provider = fakeProvider({ text: "{}" });
    const error = await expectExtractionError(
      extract({ documentType: "invoice", fields: invoiceFields, text: "x".repeat(11), provider, maxTextChars: 10 }),
    );
    expect(error.code).toBe("text_too_long");
    expect(provider.chat.calls).toHaveLength(0);
  });

  it("fails with no_text for a PDF without a text layer", async () => {
    const provider = fakeProvider({ text: "{}" });
    const error = await expectExtractionError(
      extract({ documentType: "invoice", fields: invoiceFields, text: " \n\t ", provider }),
    );
    expect(error.code).toBe("no_text");
    expect(provider.chat.calls).toHaveLength(0);
  });

  it("fails with llm_error when the answer misses the schema, keeping the raw response and usage", async () => {
    const provider = fakeProvider({
      text: JSON.stringify({ invoice_number: answer("INV-1", "Invoice Number: INV-1") }),
      inputTokens: 1500,
      outputTokens: 50,
    });
    const error = await expectExtractionError(
      extract({ documentType: "invoice", fields: invoiceFields, text, provider }),
    );
    expect(error.code).toBe("llm_error");
    expect(error.call).toMatchObject({
      inputTokens: 1500,
      outputTokens: 50,
      costUsd: (1500 * 2 + 50 * 10) / 1_000_000,
      error: expect.stringContaining("did not match"),
    });
    expect(error.call?.rawResponse).toBeTruthy();
  });

  it("runs end to end on the real invoice PDF text", async () => {
    const pdfText = await parsePdf(new Uint8Array(await readFile(INVOICE_PDF)));
    const provider = fakeProvider({
      text: JSON.stringify({
        invoice_number: answer("INV-2025-0847", "Invoice Number: INV-2025-0847"),
        issue_date: answer("2025-09-14", "Issue Date: 2025-09-14"),
        total_amount: answer("5230.29 USD", "Total Due: $5,230.29"),
      }),
    });
    const result = await extract({ documentType: "invoice", fields: invoiceFields, text: pdfText, provider });
    for (const field of result.fields) {
      expect(field.kind).toBe("value");
      if (field.kind === "value") {
        expect(pdfText.slice(field.evidenceStart, field.evidenceEnd).replace(/\s+/g, " ")).toBe(field.evidence);
      }
    }
  });
});

describe("parsePdf", () => {
  it("fails with parse_error on bytes that are not a PDF", async () => {
    const error = await expectExtractionError(parsePdf(new TextEncoder().encode("not a pdf")));
    expect(error.code).toBe("parse_error");
  });
});

describe("costUsd", () => {
  it("prices known models and returns null for unknown models or missing tokens", () => {
    expect(costUsd("claude-haiku-5-5", 1_000_000, 1_000_000)).toBeCloseTo(0.6);
    expect(costUsd("some-other-model", 1000, 100)).toBeNull();
    expect(costUsd("claude-sonnet-5-5", null, 100)).toBeNull();
  });
});

describe("createAnthropicProvider", () => {
  it("fails with llm_not_configured when the API key is missing", () => {
    expect(() => createAnthropicProvider({ ANTHROPIC_API_KEY: "  " })).toThrow(
      expect.objectContaining({ code: "llm_not_configured" }),
    );
  });

  it("reads LLM_MODEL and defaults to claude-sonnet-5-5", () => {
    expect(createAnthropicProvider({ ANTHROPIC_API_KEY: "test" }).model).toBe(DEFAULT_MODEL);
    expect(DEFAULT_MODEL).toBe("claude-sonnet-5-5");
    expect(createAnthropicProvider({ ANTHROPIC_API_KEY: "test", LLM_MODEL: "claude-haiku-5-5" }).model).toBe(
      "claude-haiku-5-5",
    );
  });
});
