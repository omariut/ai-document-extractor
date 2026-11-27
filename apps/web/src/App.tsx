import { useQuery } from "@tanstack/react-query";
import { healthResponseSchema } from "@extractor/contracts";
import styles from "./App.module.css";

async function fetchHealth() {
  const res = await fetch("/api/health");
  if (!res.ok) throw new Error(`API responded ${res.status}`);
  return healthResponseSchema.parse(await res.json());
}

export function App() {
  const health = useQuery({ queryKey: ["health"], queryFn: fetchHealth });

  return (
    <main className={styles.page}>
      <h1>Documents</h1>
      <p className={styles.status}>
        API: {health.isPending ? "checking…" : health.isError ? "unreachable" : "ok"}
      </p>
    </main>
  );
}
