import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { api } from "../api";
import { ErrorText, StatusBadge } from "../components";
import { groupValues, pollInterval, progressText } from "../logic";
import { ValueCard } from "./ValueCard";

export function DocumentDetailPage() {
  const { id = "" } = useParams();
  const queryClient = useQueryClient();
  const detail = useQuery({
    queryKey: ["documents", id],
    queryFn: () => api.document(id),
    refetchInterval: (q) => pollInterval(q.state.data && [q.state.data.status]),
  });
  const retry = useMutation({
    mutationFn: () => api.retry(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["documents"] }),
  });

  if (detail.isPending) return <p>Loading…</p>;
  if (detail.isError) {
    return (
      <>
        <Link to="/">← Documents</Link>
        <ErrorText error={detail.error} />
      </>
    );
  }

  const doc = detail.data;
  const sections = groupValues(doc.values);
  const editable = doc.version.isCurrent && doc.status === "extracted";

  return (
    <>
      <Link to="/">← Documents</Link>
      <h1>{doc.title}</h1>
      <p className="meta">
        {doc.type} · v{doc.version.versionNo} · <StatusBadge status={doc.status} />
      </p>

      {(doc.status === "queued" || doc.status === "extracting") && (
        <p>Extraction in progress. This page updates on its own.</p>
      )}
      {doc.status === "failed" && (
        <div className="failed">
          <p>
            Extraction failed{doc.error ? `: ${doc.error.message ?? doc.error.code}` : "."}
          </p>
          <button type="button" disabled={retry.isPending} onClick={() => retry.mutate()}>
            Retry
          </button>
          {retry.isError && <ErrorText error={retry.error} />}
        </div>
      )}

      {doc.status === "extracted" && (
        <>
          <p className="progress">
            <ProgressLine id={id} />
          </p>

          <h2>Needs attention</h2>
          {sections.pending.length + sections.gaps.length === 0 && <p>Nothing left to review.</p>}
          {[...sections.pending, ...sections.gaps].map((v) => (
            <ValueCard key={v.id} value={v} editable={editable} />
          ))}

          <details className="done">
            <summary>Done ({sections.done.length})</summary>
            {sections.done.map((v) => (
              <ValueCard key={v.id} value={v} editable={editable} />
            ))}
          </details>
        </>
      )}
    </>
  );
}

/** Progress comes from the API, so it always matches the list page. */
function ProgressLine({ id }: { id: string }) {
  const progress = useQuery({
    queryKey: ["documents", id, "progress"],
    queryFn: () => api.progress(id),
  });
  if (progress.isError) return <ErrorText error={progress.error} />;
  return progress.data ? progressText(progress.data) : "…";
}
