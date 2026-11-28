import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PrismaClient } from "@extractor/db";
import { FakeChatModel, type FakeReply, type LlmProvider } from "@extractor/extraction";
import type { BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";

export const fixture = (name: string) =>
  readFile(new URL(`../../../../fixtures/documents/${name}`, import.meta.url));

/**
 * What POST /documents commits: document + version 1 + queued extraction.
 * `createdSecondsAgo` backdates the extraction so the reconciler's grace has passed.
 */
export async function queuedDocument(
  prisma: PrismaClient,
  pdf: Buffer,
  opts: { type?: string; createdSecondsAgo?: number } = {},
): Promise<{ documentId: string; versionId: string; extractionId: string }> {
  const document = await prisma.document.create({
    data: { documentType: opts.type ?? "invoice", title: "worker test" },
  });
  const version = await prisma.documentVersion.create({
    data: {
      documentId: document.id,
      versionNo: 1,
      pdf: new Uint8Array(pdf),
      sha256: createHash("sha256").update(pdf).digest("hex"),
    },
  });
  await prisma.document.update({ where: { id: document.id }, data: { currentVersionId: version.id } });
  const extraction = await prisma.extraction.create({
    data: {
      documentVersionId: version.id,
      createdAt: new Date(Date.now() - (opts.createdSecondsAgo ?? 0) * 1000),
    },
  });
  return { documentId: document.id, versionId: version.id, extractionId: extraction.id };
}

const answer = (value: string, evidence = value) => ({ value, evidence, not_found_reason: "" });
const missing = (reason: string) => ({ value: "", evidence: "", not_found_reason: reason });

/**
 * A fixed LLM answer for invoice-001.pdf: two real quotes, one invented quote
 * (→ evidence_not_in_text) and two not-found fields.
 */
export const INVOICE_REPLY: FakeReply = {
  text: JSON.stringify({
    invoice_number: answer("INV-2025-0847", "Invoice Number: INV-2025-0847"),
    vendor_name: answer("Meridian Office Supplies LLC", "MERIDIAN OFFICE SUPPLIES LLC"),
    due_date: answer("2025-10-14", "Payment due: whenever convenient"),
    issue_date: missing("No issue date is stated."),
    total_amount: missing("No total is stated."),
  }),
  inputTokens: 1200,
  outputTokens: 300,
};

/**
 * A fake model that runs `beforeReply` while the "LLM call" is in flight, to
 * simulate something happening mid-extraction (supersede, lease takeover).
 */
class HookedFakeChatModel extends FakeChatModel {
  constructor(
    reply: FakeReply,
    private readonly beforeReply: () => Promise<void>,
  ) {
    super(reply);
  }

  override async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    await this.beforeReply();
    return super._generate(messages);
  }
}

export function hookedProvider(reply: FakeReply, beforeReply: () => Promise<void>): LlmProvider {
  return { model: "claude-sonnet-5-5", chat: new HookedFakeChatModel(reply, beforeReply) };
}
