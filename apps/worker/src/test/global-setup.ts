// Starts postgres:17 (real migrations + seed, as `docker compose up` does) and redis:8.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { GenericContainer, type StartedTestContainer } from "testcontainers";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
    pdfDir: string;
    redisUrl: string;
  }
}

const dbPackageDir = fileURLToPath(new URL("../../../../packages/db/", import.meta.url));

let postgres: StartedPostgreSqlContainer | undefined;
let redis: StartedTestContainer | undefined;
let pdfDir: string | undefined;

export async function setup(project: TestProject): Promise<void> {
  [postgres, redis] = await Promise.all([
    new PostgreSqlContainer("postgres:17").start(),
    new GenericContainer("redis:8").withExposedPorts(6379).start(),
  ]);
  const databaseUrl = postgres.getConnectionUri();
  pdfDir = mkdtempSync(path.join(tmpdir(), "extractor-pdfs-"));
  const env = { ...process.env, DATABASE_URL: databaseUrl, PDF_DIR: pdfDir };
  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], { cwd: dbPackageDir, env, stdio: "pipe" });
  // Built by turbo's ^build before test:integration runs.
  execFileSync("node", ["dist/seed.js"], { cwd: dbPackageDir, env, stdio: "pipe" });

  project.provide("databaseUrl", databaseUrl);
  project.provide("pdfDir", pdfDir);
  project.provide("redisUrl", `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`);
}

export async function teardown(): Promise<void> {
  if (pdfDir) rmSync(pdfDir, { recursive: true, force: true });
  await Promise.all([postgres?.stop(), redis?.stop()]);
}
