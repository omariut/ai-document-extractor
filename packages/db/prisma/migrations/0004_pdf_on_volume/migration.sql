-- PDF bytes move out of Postgres to the PdfStore (a Docker volume), keyed by
-- document_versions.sha256. Existing bytes are not copied: reset dev data with
-- `docker compose down -v`.
ALTER TABLE "document_versions" DROP COLUMN "pdf";
