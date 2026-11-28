import { readFile } from "node:fs/promises";
import { inject } from "vitest";
import { createPdfStore, type PdfStore, type PrismaClient } from "@extractor/db";
import { FakeChatModel, type FakeReply, type LlmProvider } from "@extractor/extraction";
import type { BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";

/** The suite's PdfStore: a temp dir made by global-setup (the seed writes there too). */
export const testPdfs = (): PdfStore => createPdfStore(inject("pdfDir"));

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
  const sha256 = await testPdfs().put(pdf);
  const version = await prisma.documentVersion.create({
    data: { documentId: document.id, versionNo: 1, sha256 },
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

/** What POST /documents/:id/versions commits: supersede in-flight work, next version, queued extraction. */
export async function newVersion(
  prisma: PrismaClient,
  documentId: string,
  pdf: Buffer,
): Promise<{ versionId: string; extractionId: string }> {
  const sha256 = await testPdfs().put(pdf);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM documents WHERE id = ${documentId}::uuid FOR UPDATE`;
    await tx.$executeRaw`
      UPDATE extractions e SET status = 'superseded', finished_at = now()
        FROM document_versions v
       WHERE v.id = e.document_version_id AND v.document_id = ${documentId}::uuid
         AND e.status IN ('queued', 'extracting')`;
    const last = await tx.documentVersion.count({ where: { documentId } });
    const version = await tx.documentVersion.create({
      data: { documentId, versionNo: last + 1, sha256 },
    });
    await tx.document.update({ where: { id: documentId }, data: { currentVersionId: version.id } });
    const extraction = await tx.extraction.create({ data: { documentVersionId: version.id } });
    return { versionId: version.id, extractionId: extraction.id };
  });
}

/** Correct answers for invoice-001.pdf (v1), every quote real. */
export const INVOICE_V1_REPLY: FakeReply = {
  text: JSON.stringify({
    invoice_number: answer("INV-2025-0847", "Invoice Number: INV-2025-0847"),
    vendor_name: answer("Meridian Office Supplies LLC", "MERIDIAN OFFICE SUPPLIES LLC"),
    issue_date: answer("2025-09-14", "Issue Date: 2025-09-14"),
    due_date: answer("2025-10-14", "Due Date: 2025-10-14"),
    total_amount: answer("5230.29 USD", "Total Due: $5,230.29"),
  }),
  inputTokens: 1200,
  outputTokens: 300,
};

/**
 * Correct answers for invoice-001.v2.pdf: due date and total changed. The LLM
 * picks a different quote for the invoice number and spells the vendor
 * differently; both must still count as unchanged.
 */
export const INVOICE_V2_REPLY: FakeReply = {
  text: JSON.stringify({
    invoice_number: answer("INV-2025-0847", "INV-2025-0847"),
    vendor_name: answer("MERIDIAN OFFICE SUPPLIES LLC", "MERIDIAN OFFICE SUPPLIES LLC"),
    issue_date: answer("2025-09-14", "Issue Date: 2025-09-14"),
    due_date: answer("2025-11-13", "Due Date: 2025-11-13"),
    total_amount: answer("6126.45 USD", "Total Due: $6,126.45"),
  }),
  inputTokens: 1200,
  outputTokens: 300,
};
