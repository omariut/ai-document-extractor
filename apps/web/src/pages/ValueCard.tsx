import type { ExtractedValue } from "@extractor/contracts";
import { checkValue, FORMAT_HINTS } from "@extractor/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, type ReviewBody } from "../api";
import { ErrorText } from "../components";
import { gapReasonText, reviewText } from "../logic";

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

  // Same check the API runs, so a bad value is caught before Save.
  const checked = checkValue(v.dataType, draft);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (checked.ok) review.mutate({ action: "correct", value: checked.value, note: note.trim() || undefined });
  }

  // A carried-over correction shows its corrected value too.
  const corrected = v.latestReview?.action === "correct";
  const reviewNote = v.latestReview?.note;
  const carried = v.reviewState === "carried_over";

  return (
    <article className={`card card-${v.reviewState}`}>
      <header>
        <strong>{v.label}</strong> <span className="muted">{v.dataType}</span>
        {v.changeKind === "changed" && v.reviewState === "pending" && <span className="changed">changed</span>}
        {v.reviewState !== "pending" && (
          <span className={carried ? "state carried" : "state"}>
            {carried ? `carried over · ${v.latestReview?.action === "correct" ? "corrected" : "approved"}` : v.reviewState}
          </span>
        )}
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
      {carried && <p className="muted">Review kept from the previous version: the value and its quote are unchanged.</p>}

      {v.changeKind === "changed" && v.previous && (
        <div className="previous">
          <span className="muted">Previous version: </span>
          {v.previous.value ?? <span className="gap">no value</span>}
          <span className="muted"> · {reviewText(v.previous.latestReview)}</span>
          {v.previous.latestReview?.note && <span className="muted"> · Note: {v.previous.latestReview.note}</span>}
        </div>
      )}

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
              type={v.dataType === "date" ? "date" : "text"}
              inputMode={v.dataType === "number" || v.dataType === "percent" ? "decimal" : undefined}
              value={draft}
              placeholder={FORMAT_HINTS[v.dataType].example}
              aria-invalid={draft.trim() !== "" && !checked.ok}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <label>
            Note <input value={note} placeholder="Optional" onChange={(e) => setNote(e.target.value)} />
          </label>
          <button type="submit" disabled={review.isPending || !checked.ok}>
            Save
          </button>
          <button type="button" onClick={() => setCorrecting(false)}>
            Cancel
          </button>
          {draft.trim() !== "" && !checked.ok && <p className="error">{checked.message}</p>}
        </form>
      )}

      {review.isError && <ErrorText error={review.error} />}
    </article>
  );
}
