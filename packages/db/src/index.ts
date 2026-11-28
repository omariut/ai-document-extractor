import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

export * from "./generated/prisma/client.js";

/**
 * Builds a Prisma client on the node-postgres driver adapter (required by Prisma 7).
 * The URL is passed in so each app validates its own env with zod.
 *
 * Callers own the lifecycle: on SIGTERM/SIGINT, stop the HTTP server or BullMQ
 * worker first, then `await prisma.$disconnect()`.
 */
export function createPrisma(databaseUrl: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
}

export { createPdfStore, sha256Of, type PdfStore } from "./pdf-store.js";
