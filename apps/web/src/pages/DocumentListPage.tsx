import type { DocumentSummary } from "@extractor/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type DragEvent, type FormEvent } from "react";
import { Link } from "react-router";
import { api } from "../api";
import { ErrorText, Icon, StatusBadge } from "../components";
import { filterDocuments, libraryStats, pollInterval, rowStatus, type LibraryTab } from "../logic";

export function DocumentListPage() {
  const documents = useQuery({
    queryKey: ["documents"],
    queryFn: api.documents,
    refetchInterval: (q) => pollInterval(q.state.data?.items.map((d) => d.status)),
  });
  const items = documents.data?.items ?? [];
  const stats = libraryStats(items);

  return (
    <>
      <header className="page-header">
        <div>
          <h1>Documents</h1>
          <p className="subtitle">Upload, track, and review your extracted documents.</p>
        </div>
        {documents.isSuccess && (
          <dl className="stats">
            <Stat value={stats.total} label="Total documents" />
            <Stat value={stats.needsReview} label="Files to review" tone="blue" />
            <Stat value={stats.failed} label="Failed extraction" tone={stats.failed ? "red" : undefined} />
          </dl>
        )}
      </header>

      <UploadForm />

      <section className="panel">
        {documents.isPending ? (
          <p className="panel-message">Loading…</p>
        ) : documents.isError ? (
          <div className="panel-message">
            <ErrorText error={documents.error} />
          </div>
        ) : items.length === 0 ? (
          <p className="panel-message">No documents yet. Upload a PDF above.</p>
        ) : (
          <Library docs={items} />
        )}
      </section>
    </>
  );
}

function Stat({ value, label, tone }: { value: number; label: string; tone?: "blue" | "red" }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd className={tone ? `stat-value ${tone}` : "stat-value"}>{value}</dd>
    </div>
  );
}

function Library({ docs }: { docs: DocumentSummary[] }) {
  const [tab, setTab] = useState<LibraryTab>("all");
  const [search, setSearch] = useState("");
  const stats = libraryStats(docs);
  const shown = filterDocuments(docs, tab, search);
  const tabs: { key: LibraryTab; label: string; count: number }[] = [
    { key: "all", label: "All documents", count: stats.total },
    { key: "review", label: "Needs review", count: stats.needsReview },
    { key: "failed", label: "Failed", count: stats.failed },
  ];

  return (
    <>
      <div className="panel-head">
        <h2>Document library</h2>
        <label className="search">
          <Icon name="search" />
          <input
            type="search"
            placeholder="Search documents…"
            aria-label="Search documents"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>

      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={tab === t.key ? "tab active" : "tab"}
            onClick={() => setTab(t.key)}
          >
            {t.label} <span className="count">{t.count}</span>
          </button>
        ))}
      </div>

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Title</th>
              <th>Type</th>
              <th>Version</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((doc) => (
              <DocumentRow key={doc.id} doc={doc} />
            ))}
            {shown.length === 0 && (
              <tr>
                <td colSpan={5} className="empty">
                  No documents match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <footer className="panel-foot">
        <span>
          {shown.length === docs.length ? `Showing all ${docs.length} documents` : `Showing ${shown.length} of ${docs.length} documents`}
        </span>
        <span className="foot-counts">
          <span className="green">{stats.extracted} extracted</span>
          {stats.failed > 0 && (
            <>
              <span className="dot">·</span>
              <span className="red">{stats.failed} failed</span>
            </>
          )}
        </span>
      </footer>
    </>
  );
}

function DocumentRow({ doc }: { doc: DocumentSummary }) {
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["documents"] });
  const retry = useMutation({ mutationFn: () => api.retry(doc.id), onSuccess: invalidate });
  const newVersion = useMutation({
    mutationFn: (file: File) => api.uploadVersion(doc.id, file),
    onSuccess: invalidate,
  });
  const error = retry.error ?? newVersion.error;
  const failed = doc.status === "failed";
  const href = `/documents/${doc.id}`;

  return (
    <tr className={failed ? "row-failed" : undefined}>
      <td>
        <Link to={href} className="doc-title">
          <span className="file-icon">
            <Icon name="file" size={18} />
          </span>
          {doc.title}
        </Link>
      </td>
      <td className="muted">{doc.type}</td>
      <td>
        <span className="pill">v{doc.currentVersion}</span>
      </td>
      <td>
        <RowStatusCell doc={doc} href={href} />
      </td>
      <td>
        <div className="actions">
          {failed && (
            <button type="button" className="btn btn-danger" disabled={retry.isPending} onClick={() => retry.mutate()}>
              <Icon name="retry" /> Retry
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={newVersion.isPending}
            onClick={() => fileInput.current?.click()}
          >
            <Icon name="upload" /> {newVersion.isPending ? "Uploading…" : failed ? "New version" : "Upload new version"}
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="application/pdf,.pdf"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = ""; // allow picking the same file again
              if (file) newVersion.mutate(file);
            }}
          />
        </div>
        {error && <ErrorText error={error} />}
      </td>
    </tr>
  );
}

function RowStatusCell({ doc, href }: { doc: DocumentSummary; href: string }) {
  const status = rowStatus(doc);
  if (status === "queued" || status === "extracting" || status === "failed") return <StatusBadge status={status} />;
  const { pending, gaps } = doc.progress;
  return (
    <span className="status-cell">
      {status === "reviewed" ? (
        <span className="badge badge-reviewed">
          <Icon name="check" size={14} /> All reviewed
        </span>
      ) : (
        <Link to={href} className="badge badge-review">
          Review pending · {pending} {pending === 1 ? "field" : "fields"} <Icon name="arrow" size={14} />
        </Link>
      )}
      {status === "review_pending" && gaps > 0 && <span className="pill pill-amber">{gaps === 1 ? "1 gap" : `${gaps} gaps`}</span>}
    </span>
  );
}

function UploadForm() {
  const queryClient = useQueryClient();
  const types = useQuery({ queryKey: ["document-types"], queryFn: api.documentTypes });
  const fileInput = useRef<HTMLInputElement>(null);
  const [type, setType] = useState("");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);

  const upload = useMutation({
    mutationFn: api.upload,
    onSuccess: () => {
      setTitle("");
      setFile(null);
      return queryClient.invalidateQueries({ queryKey: ["documents"] });
    },
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (type && file) upload.mutate({ type, file, title: title.trim() || undefined });
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    const dropped = e.dataTransfer.files[0];
    if (dropped) setFile(dropped); // the API rejects non-PDFs with a clear message
  }

  return (
    <form className="panel upload" onSubmit={onSubmit}>
      <h2>Upload a document</h2>
      <p className="muted">Add a PDF to extract and review its information.</p>

      <div className="upload-grid">
        <label className="field">
          <span className="field-label">Document type</span>
          <select required value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Choose type</option>
            {types.data?.items.map((t) => (
              <option key={t.key} value={t.key}>
                {t.name}
              </option>
            ))}
          </select>
        </label>

        <div className="field">
          <span className="field-label">PDF file</span>
          <button
            type="button"
            className={dragging ? "dropzone dragging" : "dropzone"}
            onClick={() => fileInput.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <Icon name="upload" size={18} />
            <span className="dropzone-text">{file ? file.name : "Choose a PDF or drag it here"}</span>
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="application/pdf,.pdf"
            hidden
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              e.target.value = "";
            }}
          />
          <span className="field-hint">PDF format</span>
        </div>

        <label className="field">
          <span className="field-label">
            Title <span className="optional">Optional</span>
          </span>
          <input placeholder="Defaults to file name" value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>

        <div className="field">
          <span className="field-label">&nbsp;</span>
          <button type="submit" className="btn btn-primary" disabled={upload.isPending || !type || !file}>
            <Icon name="upload" /> {upload.isPending ? "Uploading…" : "Upload"}
          </button>
        </div>
      </div>

      {types.isError && <ErrorText error={types.error} />}
      {upload.isError && <ErrorText error={upload.error} />}
    </form>
  );
}
