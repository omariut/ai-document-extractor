import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router";
import { api } from "../api";
import { ErrorText, StatusBadge } from "../components";
import { groupValues, pollInterval, progressText, versionNumbers } from "../logic";
import { ValueCard } from "./ValueCard";

export function DocumentDetailPage() {
  const { id = "" } = useParams();
  const [searchParams] = useSearchParams();
  const versionParam = Number(searchParams.get("version"));
  const version = Number.isInteger(versionParam) && versionParam > 0 ? versionParam : undefined;
  const queryClient = useQueryClient();
  const detail = useQuery({
    queryKey: ["documents", id, version ?? "current"],
    queryFn: () => api.document(id, version),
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
      {doc.currentVersion > 1 && <VersionSwitcher id={id} current={doc.currentVersion} shown={doc.version.versionNo} />}
      {!doc.version.isCurrent && (
        <p className="old-version">
          Older version, read-only. <Link to={`/documents/${id}`}>Go to the current version (v{doc.currentVersion})</Link>
        </p>
      )}
      {doc.status === "superseded" && <p>A newer version arrived before this one finished extracting, so it was not extracted.</p>}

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
          {doc.version.isCurrent && (
            <p className="progress">
              <ProgressLine id={id} />
            </p>
          )}

          <h2>Needs attention</h2>
          {sections.changed.length + sections.pending.length + sections.gaps.length === 0 && (
            <p>Nothing left to review.</p>
          )}
          {[...sections.changed, ...sections.pending, ...sections.gaps].map((v) => (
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

/** Links to every version, newest first; the shown one is plain text. */
function VersionSwitcher({ id, current, shown }: { id: string; current: number; shown: number }) {
  return (
    <nav className="versions">
      Versions:{" "}
      {versionNumbers(current).map((n) =>
        n === shown ? (
          <strong key={n}>v{n}</strong>
        ) : (
          <Link key={n} to={n === current ? `/documents/${id}` : `/documents/${id}?version=${n}`}>
            v{n}
          </Link>
        ),
      )}
    </nav>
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
