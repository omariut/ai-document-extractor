// Starts postgres:17, applies the real migrations and runs the real seed, so the
// suite sees exactly what `docker compose up` produces (3 types, 3 queued docs).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
    pdfDir: string;
  }
}

const dbPackageDir = fileURLToPath(new URL("../../../../packages/db/", import.meta.url));

let container: StartedPostgreSqlContainer | undefined;
let pdfDir: string | undefined;

export async function setup(project: TestProject): Promise<void> {
  container = await new PostgreSqlContainer("postgres:17").start();
  const databaseUrl = container.getConnectionUri();
  pdfDir = mkdtempSync(path.join(tmpdir(), "extractor-pdfs-"));
  const env = { ...process.env, DATABASE_URL: databaseUrl, PDF_DIR: pdfDir };

  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], { cwd: dbPackageDir, env, stdio: "pipe" });
  // Built by turbo's ^build before test:integration runs.
  execFileSync("node", ["dist/seed.js"], { cwd: dbPackageDir, env, stdio: "pipe" });

  project.provide("databaseUrl", databaseUrl);
  project.provide("pdfDir", pdfDir);
}

export async function teardown(): Promise<void> {
  if (pdfDir) rmSync(pdfDir, { recursive: true, force: true });
  await container?.stop();
}
