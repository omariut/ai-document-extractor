import type { DocumentSummary } from "@extractor/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api } from "../api";
import { ErrorText, StatusBadge } from "../components";
import { pollInterval, progressText } from "../logic";

export function DocumentListPage() {
  const documents = useQuery({
    queryKey: ["documents"],
    queryFn: api.documents,
    refetchInterval: (q) => pollInterval(q.state.data?.items.map((d) => d.status)),
  });

  return (
    <>
      <h1>Documents</h1>
      <UploadForm />
      {documents.isPending ? (
        <p>Loading…</p>
      ) : documents.isError ? (
        <ErrorText error={documents.error} />
      ) : documents.data.items.length === 0 ? (
        <p>No documents yet. Upload a PDF above.</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Title</th>
              <th>Type</th>
              <th>Version</th>
              <th>Status</th>
              <th>Progress</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {documents.data.items.map((doc) => (
              <DocumentRow key={doc.id} doc={doc} />
            ))}
          </tbody>
        </table>
      )}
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

  return (
    <tr>
      <td>
        <Link to={`/documents/${doc.id}`}>{doc.title}</Link>
      </td>
      <td>{doc.type}</td>
      <td>v{doc.currentVersion}</td>
      <td>
        <StatusBadge status={doc.status} />
      </td>
      <td>{doc.status === "extracted" ? progressText(doc.progress) : "—"}</td>
      <td className="actions">
        {doc.status === "failed" && (
          <button type="button" disabled={retry.isPending} onClick={() => retry.mutate()}>
            Retry
          </button>
        )}
        <button
          type="button"
          disabled={newVersion.isPending}
          onClick={() => fileInput.current?.click()}
        >
          {newVersion.isPending ? "Uploading…" : "Upload new version"}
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
        {error && <ErrorText error={error} />}
      </td>
    </tr>
  );
}

function UploadForm() {
  const queryClient = useQueryClient();
  const types = useQuery({ queryKey: ["document-types"], queryFn: api.documentTypes });
  const [type, setType] = useState("");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [formKey, setFormKey] = useState(0); // remount to clear the file input

  const upload = useMutation({
    mutationFn: api.upload,
    onSuccess: () => {
      setTitle("");
      setFile(null);
      setFormKey((k) => k + 1);
      return queryClient.invalidateQueries({ queryKey: ["documents"] });
    },
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (type && file) upload.mutate({ type, file, title: title.trim() || undefined });
  }

  return (
    <form key={formKey} className="upload" onSubmit={onSubmit}>
      <label>
        Type{" "}
        <select required value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">Choose…</option>
          {types.data?.items.map((t) => (
            <option key={t.key} value={t.key}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        PDF{" "}
        <input
          required
          type="file"
          accept="application/pdf,.pdf"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
      </label>
      <label>
        Title <input placeholder="Defaults to file name" value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <button type="submit" disabled={upload.isPending || !type || !file}>
        {upload.isPending ? "Uploading…" : "Upload"}
      </button>
      {types.isError && <ErrorText error={types.error} />}
      {upload.isError && <ErrorText error={upload.error} />}
    </form>
  );
}
