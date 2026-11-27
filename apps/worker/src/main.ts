import { loadEnv } from "./env.js";

loadEnv();
console.log("worker started");

// Placeholder until BullMQ + the reconciler land: keep the process alive.
const keepAlive = setInterval(() => {}, 60_000);

// Graceful shutdown: stop taking work, then exit. Leases make an abrupt kill safe too.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    console.log(`worker shutting down (${signal})`);
    clearInterval(keepAlive);
    process.exit(0);
  });
}
