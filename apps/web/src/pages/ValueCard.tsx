import type { ExtractedValue } from "@extractor/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, type ReviewBody } from "../api";
import { ErrorText } from "../components";
import { gapReasonText } from "../logic";

export function ValueCard({ value: v, editable }: { value: ExtractedValue; editable: boolean }) {
  const queryClient = useQueryClient();
  const [correcting, setCorrecting] = useState(false);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState("");

  const review = useMutation({
    mutationFn: (body: ReviewBody) => api.review(v.id, body),
    onSuccess: async () => {
      setCorrecting(false);
      // Refreshes this page, its progress line and the list.
      await queryClient.invalidateQueries({ queryKey: ["documents"] });
    },
  });

  function startCorrecting() {
    setDraft(v.currentValue ?? "");
    setNote("");
    setCorrecting(true);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (draft.trim()) review.mutate({ action: "correct", value: draft.trim(), note: note.trim() || undefined });
  }

  const corrected = v.reviewState === "corrected";
  const reviewNote = v.latestReview?.note;

  return (
    <article className={`card card-${v.reviewState}`}>
      <header>
        <strong>{v.label}</strong> <span className="muted">{v.dataType}</span>
        {v.reviewState !== "pending" && <span className="state">{v.reviewState.replace("_", " ")}</span>}
      </header>

      <div className="value">
        {corrected ? (
          <>
            <span>{v.currentValue}</span> {v.value !== null && <s className="muted">{v.value}</s>}
          </>
        ) : v.value !== null ? (
          <span>{v.value}</span>
        ) : (
          <span className="gap">{gapReasonText(v.gapReason)}</span>
        )}
      </div>

      {v.evidence && (
        <blockquote className={v.value === null ? "rejected" : undefined}>
          {v.value === null && <span className="muted">Rejected quote: </span>}“{v.evidence}”
        </blockquote>
      )}
      {reviewNote && <p className="muted">Note: {reviewNote}</p>}

      {editable && !correcting && (
        <div className="actions">
          <button
            type="button"
            disabled={review.isPending}
            onClick={() => review.mutate({ action: "approve" })}
          >
            Approve
          </button>
          <button type="button" disabled={review.isPending} onClick={startCorrecting}>
            Correct
          </button>
        </div>
      )}

      {editable && correcting && (
        <form className="correct" onSubmit={onSubmit}>
          <label>
            Value{" "}
            <input
              autoFocus
              required
              value={draft}
              placeholder={v.hint ?? v.dataType}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <label>
            Note <input value={note} placeholder="Optional" onChange={(e) => setNote(e.target.value)} />
          </label>
          <button type="submit" disabled={review.isPending || !draft.trim()}>
            Save
          </button>
          <button type="button" onClick={() => setCorrecting(false)}>
            Cancel
          </button>
        </form>
      )}

      {review.isError && <ErrorText error={review.error} />}
    </article>
  );
}
