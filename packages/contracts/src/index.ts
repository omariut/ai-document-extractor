// zod request/response schemas shared by apps/api and apps/web.
import { z } from "zod";
import { DATA_TYPES } from "@extractor/core";

export const dataTypeSchema = z.enum(DATA_TYPES);

export const healthResponseSchema = z.object({ status: z.literal("ok") });
export type HealthResponse = z.infer<typeof healthResponseSchema>;
