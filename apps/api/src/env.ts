import { z } from "zod";

const envSchema = z.object({
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().positive().default(8000),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  // Shared with the api/worker: uploaded PDFs, named by sha256.
  PDF_DIR: z.string().min(1),
});

export type Env = z.infer<typeof envSchema>;

// Fail fast at boot with a readable message instead of a runtime surprise later.
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
