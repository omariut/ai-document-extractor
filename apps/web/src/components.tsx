import type { ExtractionStatus } from "@extractor/contracts";

export function StatusBadge({ status }: { status: ExtractionStatus }) {
  return <span className={`badge badge-${status}`}>{status}</span>;
}

export function ErrorText({ error }: { error: Error }) {
  return (
    <p className="error" role="alert">
      {error.message}
    </p>
  );
}
