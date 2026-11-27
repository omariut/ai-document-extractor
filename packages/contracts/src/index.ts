// zod request/response schemas shared by apps/api and apps/web.
// JSON keys are camelCase; enum values match the Postgres enums/labels.
import { z } from "zod";
import { DATA_TYPES } from "@extractor/core";

export const dataTypeSchema = z.enum(DATA_TYPES);

export const healthResponseSchema = z.object({ status: z.literal("ok") });
export type HealthResponse = z.infer<typeof healthResponseSchema>;

// ── Enums ─────────────────────────────────────────────────────────────────────
export const extractionStatusSchema = z.enum([
  "queued",
  "extracting",
  "extracted",
  "failed",
  "superseded",
]);
export type ExtractionStatus = z.infer<typeof extractionStatusSchema>;

/** Status of the current version's latest extraction. Only older versions get superseded. */
export const documentStatusSchema = extractionStatusSchema.exclude(["superseded"]);
export type DocumentStatus = z.infer<typeof documentStatusSchema>;

export const changeKindSchema = z.enum(["new", "unchanged", "changed"]);
export const reviewActionSchema = z.enum(["approve", "correct"]);
export const gapReasonSchema = z.enum(["not_found", "evidence_not_in_text"]);

/** Derived from the latest review, never stored (ARCHITECTURE.md §3.3). */
export const reviewStateSchema = z.enum(["pending", "approved", "corrected", "carried_over"]);
export type ReviewState = z.infer<typeof reviewStateSchema>;

const timestamp = z.iso.datetime({ offset: true });

// ── Errors ────────────────────────────────────────────────────────────────────
export const errorResponseSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;

// ── Document types ────────────────────────────────────────────────────────────
export const fieldDefinitionSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  label: z.string(),
  dataType: dataTypeSchema,
  hint: z.string().nullable(),
  position: z.number().int(),
});
export type FieldDefinition = z.infer<typeof fieldDefinitionSchema>;

export const documentTypeSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  /** Active (non-deprecated) fields, ordered by position. */
  fields: z.array(fieldDefinitionSchema),
});
export type DocumentType = z.infer<typeof documentTypeSchema>;

export const documentTypesResponseSchema = z.object({ items: z.array(documentTypeSchema) });
export type DocumentTypesResponse = z.infer<typeof documentTypesResponseSchema>;

// ── Progress ──────────────────────────────────────────────────────────────────
/**
 * Counts for one version's values. Every value is in exactly one of
 * pending/approved/corrected/carriedOver; `gaps` counts values with no
 * extracted value and overlaps the others.
 */
export const progressSchema = z.object({
  pending: z.number().int().nonnegative(),
  approved: z.number().int().nonnegative(),
  corrected: z.number().int().nonnegative(),
  carriedOver: z.number().int().nonnegative(),
  gaps: z.number().int().nonnegative(),
});
export type Progress = z.infer<typeof progressSchema>;

// ── Document list ─────────────────────────────────────────────────────────────
export const documentSummarySchema = z.object({
  id: z.uuid(),
  type: z.string(),
  title: z.string(),
  currentVersion: z.number().int().positive(),
  status: documentStatusSchema,
  progress: progressSchema,
  createdAt: timestamp,
});
export type DocumentSummary = z.infer<typeof documentSummarySchema>;

export const documentListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** Opaque keyset cursor from a previous page's `nextCursor`. */
  cursor: z.string().min(1).optional(),
});
export type DocumentListQuery = z.infer<typeof documentListQuerySchema>;

export const documentListResponseSchema = z.object({
  items: z.array(documentSummarySchema),
  nextCursor: z.string().nullable(),
});
export type DocumentListResponse = z.infer<typeof documentListResponseSchema>;

// ── Document detail ───────────────────────────────────────────────────────────
export const documentParamsSchema = z.object({ id: z.uuid() });
export const documentDetailQuerySchema = z.object({
  version: z.coerce.number().int().positive().optional(),
});

export const reviewSchema = z.object({
  id: z.uuid(),
  action: reviewActionSchema,
  correctedValue: z.string().nullable(),
  note: z.string().nullable(),
  carriedFromReviewId: z.uuid().nullable(),
  createdAt: timestamp,
});
export type Review = z.infer<typeof reviewSchema>;

export const extractedValueSchema = z.object({
  id: z.uuid(),
  fieldKey: z.string(),
  label: z.string(),
  dataType: dataTypeSchema,
  hint: z.string().nullable(),
  /** As extracted by the LLM; null means a gap. */
  value: z.string().nullable(),
  evidence: z.string().nullable(),
  evidenceStart: z.number().int().nullable(),
  evidenceEnd: z.number().int().nullable(),
  gapReason: gapReasonSchema.nullable(),
  changeKind: changeKindSchema,
  reviewState: reviewStateSchema,
  latestReview: reviewSchema.nullable(),
  /** What the UI shows: latest correction, else the extracted value. */
  currentValue: z.string().nullable(),
  /** The same field in the last extracted version; null when changeKind is 'new'. */
  previous: z
    .object({
      id: z.uuid(),
      value: z.string().nullable(),
      latestReview: reviewSchema.nullable(),
    })
    .nullable(),
});
export type ExtractedValue = z.infer<typeof extractedValueSchema>;

export const documentDetailSchema = z.object({
  id: z.uuid(),
  type: z.string(),
  title: z.string(),
  createdAt: timestamp,
  currentVersion: z.number().int().positive(),
  version: z.object({
    id: z.uuid(),
    versionNo: z.number().int().positive(),
    sha256: z.string(),
    createdAt: timestamp,
    isCurrent: z.boolean(),
  }),
  /** Status of this version's latest extraction (older versions may be superseded). */
  status: extractionStatusSchema,
  error: z.object({ code: z.string(), message: z.string().nullable() }).nullable(),
  values: z.array(extractedValueSchema),
});
export type DocumentDetail = z.infer<typeof documentDetailSchema>;

// ── Uploads ───────────────────────────────────────────────────────────────────
export const uploadResponseSchema = z.object({ document: documentSummarySchema });
export type UploadResponse = z.infer<typeof uploadResponseSchema>;

// ── Reviews ───────────────────────────────────────────────────────────────────
export const valueParamsSchema = z.object({ id: z.uuid() });

/** Approve the extracted value, or correct it. Every request appends a review row. */
export const reviewRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }),
  z.object({
    action: z.literal("correct"),
    value: z.string().trim().min(1),
    /** Blank notes are stored as null. */
    note: z
      .string()
      .trim()
      .optional()
      .transform((n) => n || null),
  }),
]);
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

export const reviewResponseSchema = z.object({ review: reviewSchema });
export type ReviewResponse = z.infer<typeof reviewResponseSchema>;
