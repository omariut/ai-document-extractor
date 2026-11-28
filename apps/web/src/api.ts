// Thin fetch wrappers. Every response is parsed with the shared zod contracts.
import {
  documentDetailSchema,
  documentListResponseSchema,
  documentTypesResponseSchema,
  errorResponseSchema,
  progressSchema,
  reviewResponseSchema,
  uploadResponseSchema,
} from "@extractor/contracts";

/** Request body as sent (the contract's parsed type turns a blank note into null). */
export type ReviewBody = { action: "approve" } | { action: "correct"; value: string; note?: string };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface Schema<T> {
  parse(data: unknown): T;
}

async function request<T>(schema: Schema<T>, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, init);
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const parsed = errorResponseSchema.safeParse(body);
    const { code, message } = parsed.success
      ? parsed.data.error
      : { code: "http_error", message: `Request failed (${res.status})` };
    throw new ApiError(res.status, code, message);
  }
  return schema.parse(body);
}

function postJson(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

export const api = {
  documentTypes: () => request(documentTypesResponseSchema, "/document-types"),
  // Single page: plenty for this app. Paging through nextCursor is a documented cut.
  documents: () => request(documentListResponseSchema, "/documents?limit=100"),
  document: (id: string, version?: number) =>
    request(documentDetailSchema, `/documents/${id}${version === undefined ? "" : `?version=${version}`}`),
  progress: (id: string) => request(progressSchema, `/documents/${id}/progress`),

  upload: (form: { type: string; file: File; title?: string }) => {
    const body = new FormData();
    body.append("type", form.type);
    if (form.title) body.append("title", form.title);
    body.append("file", form.file);
    return request(uploadResponseSchema, "/documents", { method: "POST", body });
  },
  uploadVersion: (id: string, file: File) => {
    const body = new FormData();
    body.append("file", file);
    return request(uploadResponseSchema, `/documents/${id}/versions`, { method: "POST", body });
  },
  retry: (id: string) => request(uploadResponseSchema, `/documents/${id}/retry`, { method: "POST" }),
  review: (valueId: string, review: ReviewBody) =>
    request(reviewResponseSchema, `/values/${valueId}/review`, postJson(review)),
};
