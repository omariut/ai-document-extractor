import { createPdfStore, createPrisma } from "@extractor/db";
import { createExtractionQueue, enqueueExtraction, producerConnection } from "@extractor/extraction";
import { buildApp } from "./app.js";
import { loadEnv } from "./env.js";

const env = loadEnv();
const prisma = createPrisma(env.DATABASE_URL);
const queue = createExtractionQueue(producerConnection(env.REDIS_URL));
const pdfs = createPdfStore(env.PDF_DIR);
const app = buildApp({ prisma, pdfs, enqueue: (id) => enqueueExtraction(queue, id), logger: true });
// Redis being down must not crash the API: uploads still commit, the reconciler delivers.
queue.on("error", (error) => app.log.warn({ err: error }, "redis queue error"));

// On `docker compose stop/restart`: stop accepting requests and let in-flight
// ones finish, then release the Redis connection and the database pool.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, "shutting down");
    void app
      .close()
      .then(() => queue.close())
      .then(() => prisma.$disconnect())
      .then(() => process.exit(0));
  });
}

await app.listen({ host: env.HOST, port: env.PORT });
