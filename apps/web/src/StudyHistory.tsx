import { useRef, useState } from "react";
import type { PublicStudyHistoryItem } from "@atlas/contracts";
import { AccessibleDialog } from "./AccessibleDialog.js";

export function StudyHistory(props: {
  studies: PublicStudyHistoryItem[];
  loading: boolean;
  notice: string | null;
  onResume: (studyId: string) => void;
  onReset: (studyId: string) => Promise<void>;
  onDelete: (studyId: string) => Promise<void>;
}) {
  const [confirmation, setConfirmation] = useState<{ studyId: string; action: "reset" | "delete" } | null>(null);
  const [pending, setPending] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);

  async function confirm(): Promise<void> {
    if (!confirmation || pending) return;
    setPending(true);
    try {
      if (confirmation.action === "reset") await props.onReset(confirmation.studyId);
      else await props.onDelete(confirmation.studyId);
      setConfirmation(null);
    } finally { setPending(false); }
  }

  return (
    <section className="study-history" aria-labelledby="study-history-title">
      <header><div><p className="eyebrow">Local field archive</p><h2 id="study-history-title">Study History</h2></div><p>Resume a saved route or open a due retrieval check. Statuses describe evidence, never percentage mastery.</p></header>
      {props.notice ? <p className="history-notice" role="status">{props.notice}</p> : null}
      {props.loading ? <p>Reading local study records…</p> : props.studies.length === 0 ? <p className="history-empty">No saved studies yet. A route appears here as soon as you start one.</p> : (
        <ol>
          {props.studies.map((study) => <li key={study.id}>
            <div className="history-index" aria-hidden="true">{study.status === "review_due" ? "↺" : study.status === "needs_revisit" ? "!" : "•"}</div>
            <div className="history-copy"><span className={`history-status ${study.status}`}>{study.statusLabel}</span><h3>{study.title}</h3><p>Last local change {new Date(study.updatedAt).toLocaleString()}</p>{study.dueReview ? <p className="review-due-copy"><strong>{study.dueReview.statusLabel}</strong> · window {study.dueReview.reviewNumber} · due {new Date(study.dueReview.dueAt).toLocaleString()}</p> : null}{study.cleanup.providerCleanup === "pending_key" ? <p>{study.cleanup.localData === "removed" ? "Local removal is complete; provider cleanup will resume only when the matching key is entered." : "A prior provider cleanup remains private and will resume only when the matching key is entered."}</p> : study.cleanup.providerCleanup === "retry_pending" ? <p>{study.cleanup.localData === "removed" ? "Local removal is complete; provider cleanup is waiting for a safe retry." : "A prior provider cleanup is waiting for a safe retry."}</p> : null}</div>
            <div className="history-actions"><button type="button" className="secondary-action" onClick={() => props.onResume(study.id)}>{study.status === "review_due" ? "Open due review" : "Resume"}</button><button type="button" className="text-button" onClick={() => setConfirmation({ studyId: study.id, action: "reset" })}>Reset</button><button type="button" className="text-button danger-link" onClick={() => setConfirmation({ studyId: study.id, action: "delete" })}>Delete</button></div>
          </li>)}
        </ol>
      )}
      {confirmation ? <AccessibleDialog className="history-confirm" eyebrow="Local data decision" title={confirmation.action === "delete" ? "Delete this study?" : "Reset this study?"} description="Active revisions and jobs are revoked first. Local source data is then removed. Provider cleanup may finish later with the matching key; no path or provider identifier is shown here." onClose={() => setConfirmation(null)} pending={pending} initialFocusRef={confirmRef}><div><button type="button" className="text-button" disabled={pending} onClick={() => setConfirmation(null)}>Keep study</button><button ref={confirmRef} type="button" className="secondary-action" disabled={pending} onClick={() => void confirm()}>{pending ? "Removing local data…" : confirmation.action === "delete" ? "Delete local study" : "Reset to a new route"}</button></div></AccessibleDialog> : null}
    </section>
  );
}
