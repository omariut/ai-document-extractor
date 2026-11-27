import { createPrisma } from "@extractor/db";
import { buildApp } from "./app.js";
import { loadEnv } from "./env.js";

const env = loadEnv();
const prisma = createPrisma(env.DATABASE_URL);
const app = buildApp({ prisma, logger: true });

// On `docker compose stop/restart`: stop accepting requests and let in-flight
// ones finish, then release the database pool.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, "shutting down");
    void app
      .close()
      .then(() => prisma.$disconnect())
      .then(() => process.exit(0));
  });
}

await app.listen({ host: env.HOST, port: env.PORT });
