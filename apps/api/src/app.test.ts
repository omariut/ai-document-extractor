import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { errorResponseSchema, healthResponseSchema } from "@extractor/contracts";
import { createPdfStore, createPrisma } from "@extractor/db";
import { z } from "zod";
import { buildApp } from "./app.js";
import { badRequest } from "./errors.js";

// No query runs in these tests, so the pg pool never opens a connection.
const prisma = createPrisma("postgres://unused:unused@127.0.0.1:1/unused");
const app = buildApp({ prisma, pdfs: createPdfStore("/nonexistent") }); // no upload reaches the store

beforeAll(async () => {
  app.get("/test/http-error", async () => {
    throw badRequest("unknown_type", "Unknown document type 'x'");
  });
  app.get("/test/zod-error", async () => z.object({ id: z.uuid() }).parse({ id: "nope" }));
  app.get("/test/crash", async () => {
    throw new Error("secret detail");
  });
  app.post("/test/upload", async (request) => {
    await request.file();
    return {};
  });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe("GET /health", () => {
  it("returns ok and matches the shared contract", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(healthResponseSchema.parse(res.json())).toEqual({ status: "ok" });
  });
});

describe("error handler", () => {
  const errorOf = async (url: string) => {
    const res = await app.inject({ method: "GET", url });
    return { status: res.statusCode, body: errorResponseSchema.parse(res.json()) };
  };

  it("sends HttpError status and code", async () => {
    const { status, body } = await errorOf("/test/http-error");
    expect(status).toBe(400);
    expect(body.error.code).toBe("unknown_type");
  });

  it("maps a ZodError to 400 validation_error", async () => {
    const { status, body } = await errorOf("/test/zod-error");
    expect(status).toBe(400);
    expect(body.error.code).toBe("validation_error");
  });

  it("hides unexpected error details behind 500 internal_error", async () => {
    const { status, body } = await errorOf("/test/crash");
    expect(status).toBe(500);
    expect(body.error).toEqual({ code: "internal_error", message: "Internal server error" });
  });

  it("returns 404 not_found for unknown routes", async () => {
    const { status, body } = await errorOf("/nope");
    expect(status).toBe(404);
    expect(body.error.code).toBe("not_found");
  });

  it("maps a non-multipart upload body to 4xx multipart_required", async () => {
    const res = await app.inject({ method: "POST", url: "/test/upload", payload: { a: 1 } });
    expect(res.statusCode).toBe(406);
    expect(errorResponseSchema.parse(res.json()).error.code).toBe("multipart_required");
  });
});
