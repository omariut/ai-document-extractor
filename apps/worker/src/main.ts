import { createPdfStore, createPrisma } from "@extractor/db";
import { createAnthropicProvider } from "@extractor/extraction";
import { loadEnv } from "./env.js";
import { jsonLogger as log } from "./log.js";
import { startWorker } from "./worker.js";

const env = loadEnv();
const prisma = createPrisma(env.DATABASE_URL);
const worker = startWorker({
  prisma,
  pdfs: createPdfStore(env.PDF_DIR),
  redisUrl: env.REDIS_URL,
  // Reads ANTHROPIC_API_KEY and LLM_MODEL per job; a missing key fails that extraction.
  provider: () => createAnthropicProvider(process.env),
  concurrency: env.WORKER_CONCURRENCY,
  log,
});

// On `docker compose stop/restart`: stop taking jobs and let active ones finish,
// then release the database pool. If the grace period runs out first, the lease
// expires and the reconciler requeues the extraction.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    log.info("worker shutting down", { signal });
    void worker
      .stop()
      .then(() => prisma.$disconnect())
      .then(() => process.exit(0));
  });
}
