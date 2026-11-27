import type { Prisma } from "@extractor/db";

/**
 * Locks the document row until the transaction ends. Every write that depends on
 * which version is current takes this lock: uploads, retries, reviews, and the
 * worker's fenced commit. Returns null if the document doesn't exist.
 */
export async function lockDocument(
  tx: Prisma.TransactionClient,
  documentId: string,
): Promise<{ currentVersionId: string | null } | null> {
  const rows = await tx.$queryRaw<{ current_version_id: string | null }[]>`
    SELECT current_version_id FROM documents WHERE id = ${documentId}::uuid FOR UPDATE`;
  const row = rows[0];
  return row ? { currentVersionId: row.current_version_id } : null;
}
