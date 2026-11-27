// Starts postgres:17, applies the real migrations and runs the real seed, so the
// suite sees exactly what `docker compose up` produces (3 types, 3 queued docs).
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const dbPackageDir = fileURLToPath(new URL("../../../../packages/db/", import.meta.url));

let container: StartedPostgreSqlContainer | undefined;

export async function setup(project: TestProject): Promise<void> {
  container = await new PostgreSqlContainer("postgres:17").start();
  const databaseUrl = container.getConnectionUri();
  const env = { ...process.env, DATABASE_URL: databaseUrl };

  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], { cwd: dbPackageDir, env, stdio: "pipe" });
  // Built by turbo's ^build before test:integration runs.
  execFileSync("node", ["dist/seed.js"], { cwd: dbPackageDir, env, stdio: "pipe" });

  project.provide("databaseUrl", databaseUrl);
}

export async function teardown(): Promise<void> {
  await container?.stop();
}
