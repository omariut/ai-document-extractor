import { afterAll, describe, expect, it } from "vitest";
import { healthResponseSchema } from "@extractor/contracts";
import { buildApp } from "./app.js";

describe("GET /health", () => {
  const app = buildApp();
  afterAll(() => app.close());

  it("returns ok and matches the shared contract", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(healthResponseSchema.parse(res.json())).toEqual({ status: "ok" });
  });
});
