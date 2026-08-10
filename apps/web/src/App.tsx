import { useCallback, useEffect, useState } from "react";
import type { PublicStudyHistoryItem, PublicStudyRecovery } from "@atlas/contracts";
import { SettingsDialog } from "./SettingsDialog.js";
import { LearningWorkspace } from "./LearningWorkspace.js";
import { StudyHistory } from "./StudyHistory.js";
import { FlowLayoutProvider } from "./flow-layout-manager.js";
import { fetchWithCsrfRecovery } from "./csrf-fetch.js";

const landmarks = [
  { marker: "01", label: "Confirm the question", note: "You decide what the source says and what you want to learn." },
  { marker: "02", label: "Find the useful starting point", note: "A short check avoids repeating what you already know." },
  { marker: "03", label: "Build evidence that lasts", note: "Fresh practice shows what is supported now and what needs a revisit." }
];

export function App() {
  const [activeStudy, setActiveStudy] = useState<string | "new" | null>(null);
  const [workspaceMode, setWorkspaceMode] = useState<"standard" | "flow" | "atlas">("standard");
  const [layoutStudy, setLayoutStudy] = useState<{ studyId: string; csrfToken: string } | null>(null);
  const [history, setHistory] = useState<PublicStudyHistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyNotice, setHistoryNotice] = useState<string | null>(null);
  const refreshHistory = useCallback(async () => {
    setHistoryLoading(true);
    try { setHistory(await fetchJson<PublicStudyHistoryItem[]>("/api/studies")); }
    catch {
      setHistory([]);
      setHistoryNotice("Study History is temporarily unavailable. Existing local study data was not changed.");
    }
    finally { setHistoryLoading(false); }
  }, []);
  useEffect(() => { void refreshHistory(); }, [refreshHistory]);
  function openStudy(studyId: string | "new" = "new"): void { setActiveStudy(studyId); setWorkspaceMode("standard"); requestAnimationFrame(() => document.getElementById("workspace-title")?.focus()); }
  function closeStudy(): void { setActiveStudy(null); setWorkspaceMode("standard"); setLayoutStudy(null); void refreshHistory(); requestAnimationFrame(() => document.getElementById("start-study")?.focus()); }

  async function mutateStudy(studyId: string, action: "reset" | "delete"): Promise<void> {
    try {
      const session = await fetchJson<{ csrfToken: string }>("/api/session");
      const recovery = await fetchJson<PublicStudyRecovery>(`/api/studies/${studyId}/recovery`);
      const response = await fetchJson<{ cleanup: { providerCleanup: string } }>(action === "reset" ? `/api/studies/${studyId}/reset` : `/api/studies/${studyId}`, {
        method: action === "reset" ? "POST" : "DELETE",
        headers: { "content-type": "application/json", "x-csrf-token": session.csrfToken },
        body: JSON.stringify({ commandId: crypto.randomUUID(), expectedStudyVersion: recovery.studyVersion })
      });
      setHistoryNotice(response.cleanup.providerCleanup === "pending_key" || response.cleanup.providerCleanup === "retry_pending" ? "Local data was removed. Provider cleanup remains private and will retry only with the matching key." : action === "reset" ? "The study was reset to a clean local route." : "The local study was deleted.");
      await refreshHistory();
    } catch {
      setHistoryNotice("The local archive did not change. Refresh the study status and try again when you are ready.");
    }
  }
  return (
    <div className="app-shell" data-workspace-mode={workspaceMode}>
      <a className="skip-link" href="#main">Skip to main content</a>
      <header className="site-header">
        <a className="wordmark" href="#main" aria-label="Adaptive Learning Atlas home">
          <span className="wordmark-mark" aria-hidden="true">ALA</span>
          <span>Adaptive Learning Atlas</span>
        </a>
        <nav aria-label="Primary navigation">
          {activeStudy ? <button className="text-button" type="button" onClick={closeStudy}>Study History</button> : <a href="#field-notes">How it works</a>}
          <SettingsDialog />
        </nav>
      </header>

      <main id="main" tabIndex={-1}>
        {activeStudy ? <FlowLayoutProvider studyId={layoutStudy?.studyId ?? null} csrfToken={layoutStudy?.csrfToken ?? null}><LearningWorkspace onExit={closeStudy} resumeStudyId={activeStudy === "new" ? undefined : activeStudy} onWorkspaceModeChange={setWorkspaceMode} onStudyReady={setLayoutStudy} /></FlowLayoutProvider> : <>
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-copy">
            <p className="eyebrow">A field guide for difficult questions</p>
            <h1 id="hero-title">See the path.<br />Prove the learning.</h1>
            <p className="lede">Bring one mathematics or science question. The atlas helps you find the right starting point, work through it, and gather honest evidence of what you can do.</p>
            <button id="start-study" className="primary-action" type="button" onClick={() => openStudy()} aria-describedby="foundation-note">
              Help me learn this
              <span aria-hidden="true">↗</span>
            </button>
            <p className="foundation-note" id="foundation-note">Text and one-screenshot intake are ready in this local build.</p>
          </div>

          <div className="atlas-preview" aria-label="Illustration of a learning trail">
            <svg className="contours" viewBox="0 0 620 520" aria-hidden="true">
              <path d="M-20 410C90 300 160 470 280 350s170-50 360-230" />
              <path d="M-10 450c130-120 210 30 320-70s160-45 330-220" />
              <path d="M40 505c110-135 220-10 330-105s145-55 245-190" />
            </svg>
            <div className="trail-line" aria-hidden="true" />
            <div className="landmark landmark-origin"><span>Question</span><strong>Start with what<br />you actually need</strong></div>
            <div className="landmark landmark-objective"><span>Target</span><strong>One clear<br />capability</strong></div>
            <div className="landmark landmark-evidence"><span aria-hidden="true">✓</span><strong>Evidence</strong><small>supported now</small></div>
            <p className="map-caption"><span>Plate 01</span> A learning trail stays focused on the confirmed destination.</p>
          </div>
        </section>

        <section className="field-notes" id="field-notes" aria-labelledby="field-notes-title">
          <header>
            <p className="eyebrow">Field notes</p>
            <h2 id="field-notes-title">A deliberate route, not a conversation maze.</h2>
          </header>
          <ol>
            {landmarks.map((landmark) => (
              <li key={landmark.marker}>
                <span className="step-marker" aria-hidden="true">{landmark.marker}</span>
                <div><h3>{landmark.label}</h3><p>{landmark.note}</p></div>
              </li>
            ))}
          </ol>
        </section>
        <StudyHistory studies={history} loading={historyLoading} notice={historyNotice} onResume={openStudy} onReset={(studyId) => mutateStudy(studyId, "reset")} onDelete={(studyId) => mutateStudy(studyId, "delete")} />
        </>}
      </main>

      <footer><span>Local-first · Your provider key stays on this device</span><span>Construct-specific learning route</span></footer>
    </div>
  );
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const request: RequestInit = { credentials: "same-origin", cache: "no-store", ...init };
  const csrfToken = new Headers(request.headers).get("x-csrf-token");
  const response = csrfToken
    ? await fetchWithCsrfRecovery(url, request, csrfToken)
    : await fetch(url, request);
  if (!response.ok) throw new Error("The local study archive could not complete that action.");
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
