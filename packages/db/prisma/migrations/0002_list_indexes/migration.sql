-- Keyset paging for GET /documents: ORDER BY created_at DESC, id DESC.
CREATE INDEX "documents_keyset" ON "documents"("created_at" DESC, "id" DESC);

-- Latest extraction of a version (document status). The partial indexes in
-- 0001 only cover active/successful rows, not failed or superseded ones.
CREATE INDEX "extractions_latest" ON "extractions"("document_version_id", "created_at" DESC);
