import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { EffectiveModelConfiguration, ProviderMode, PublicModelCatalog, ReadinessReason } from "@atlas/contracts";
import { AccessibleDialog } from "./AccessibleDialog.js";
import { fetchWithCsrfRecovery } from "./csrf-fetch.js";

type KeyStatus = { configured: boolean; source: "memory" | "environment" | "none" };
type SettingsFailure = { code?: string; message?: string; reasons?: ReadinessReason[] };
const SETTINGS_RETRY_DELAYS_MS = [0, 250, 500, 1_000, 2_000, 4_000] as const;

export function SettingsDialog() {
  const [open, setOpen] = useState(false);
  const [csrfToken, setCsrfToken] = useState("");
  const [catalog, setCatalog] = useState<PublicModelCatalog | null>(null);
  const [keyStatus, setKeyStatus] = useState<KeyStatus>({ configured: false, source: "none" });
  const [apiKey, setApiKey] = useState("");
  const [provider, setProvider] = useState<ProviderMode>("fixture");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [mode, setMode] = useState<"standard" | "pro">("standard");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const loadAttemptRef = useRef(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);

  const loadSettings = useCallback(async () => {
    const attempt = ++loadAttemptRef.current;
    setLoading(true);
    setLoadError("");
    setMessage("");
    setCsrfToken("");
    setCatalog(null);
    try {
      let lastFailure: unknown = new Error("Settings request failed.");
      for (const delayMs of SETTINGS_RETRY_DELAYS_MS) {
        if (delayMs > 0) await delay(delayMs);
        if (attempt !== loadAttemptRef.current) return;
        try {
          const [session, status, availableCatalog, current] = await Promise.all([
            fetchSettingsJson<{ csrfToken: string }>("/api/session"),
            fetchSettingsJson<KeyStatus>("/api/settings/key-status"),
            fetchSettingsJson<PublicModelCatalog>("/api/settings/catalog"),
            fetchSettingsJson<EffectiveModelConfiguration>("/api/settings/model-configuration")
          ]);
          if (attempt !== loadAttemptRef.current) return;
          setCsrfToken(session.csrfToken);
          setKeyStatus(status);
          setCatalog(availableCatalog);
          setProvider(current.provider);
          setModel(current.model);
          setEffort(current.effort);
          setMode(current.mode);
          requestAnimationFrame(() => keyRef.current?.focus());
          return;
        } catch (reason) {
          lastFailure = reason;
          if (isNotReadyFailure(reason)) break;
        }
      }
      if (attempt === loadAttemptRef.current) setLoadError(settingsLoadMessage(lastFailure));
    } finally {
      if (attempt === loadAttemptRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadSettings();
    return () => { loadAttemptRef.current += 1; };
  }, [loadSettings, open]);

  function openSettings(): void {
    setLoading(true);
    setLoadError("");
    setOpen(true);
  }

  function close(): void {
    if (pending) return;
    setOpen(false);
    setLoading(false);
    setApiKey("");
    setMessage("");
    setLoadError("");
    requestAnimationFrame(() => triggerRef.current?.focus());
  }

  async function saveKey(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    const keyToSend = apiKey;
    setApiKey("");
    try {
      const response = await fetchWithCsrfRecovery("/api/settings/key", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ apiKey: keyToSend })
      }, csrfToken);
      if (response.ok) {
        setKeyStatus({ configured: true, source: "memory" });
        setProvider("openai");
        setMessage("Key ready. Live OpenAI is now selected.");
      } else setMessage("The key was not accepted.");
    } catch {
      setMessage("The key could not be sent to the local server.");
    } finally {
      setPending(false);
    }
  }

  async function forgetKey(): Promise<void> {
    if (pending) return;
    setPending(true);
    try {
      const response = await fetchWithCsrfRecovery("/api/settings/key", { method: "DELETE", credentials: "same-origin", headers: { "x-csrf-token": csrfToken } }, csrfToken);
      if (response.ok) {
        const status = await fetchSettingsJson<KeyStatus>("/api/settings/key-status");
        setKeyStatus(status);
        if (!status.configured) setProvider("fixture");
        setMessage(status.source === "environment" ? "The environment key remains available." : "The in-memory key was forgotten.");
      } else setMessage("The in-memory key could not be forgotten.");
    } catch {
      setMessage("The local server could not be reached while forgetting the key.");
    } finally {
      setPending(false);
    }
  }

  async function applyConfiguration(): Promise<void> {
    if (pending) return;
    setPending(true);
    try {
      const response = await fetchWithCsrfRecovery("/api/settings/model-configuration", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ provider, model, effort, mode })
      }, csrfToken);
      if (response.ok) setMessage(provider === "openai" ? "Live OpenAI configuration applied." : "Deterministic local fixtures applied.");
      else {
        const failure = await response.json().catch(() => ({})) as { message?: string };
        setMessage(failure.message ?? "The model configuration was not accepted.");
      }
    } catch {
      setMessage("The local server could not be reached while applying the configuration.");
    } finally {
      setPending(false);
    }
  }

  const selectedModel = catalog?.models.find((entry) => entry.id === model);

  return (
    <>
      <button ref={triggerRef} className="icon-button" type="button" aria-label="Open settings" title="Settings" onClick={openSettings}>
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 8.25A3.75 3.75 0 1 0 12 15.75 3.75 3.75 0 0 0 12 8.25Zm8 3.75-2.1-.9a6.4 6.4 0 0 0-.5-1.2l.85-2.12-2.03-2.03-2.12.85a6.4 6.4 0 0 0-1.2-.5L12 4H9.13l-.9 2.1a6.4 6.4 0 0 0-1.2.5l-2.12-.85-2.03 2.03.85 2.12a6.4 6.4 0 0 0-.5 1.2L1.13 12v2.87l2.1.9c.13.42.3.82.5 1.2l-.85 2.12 2.03 2.03 2.12-.85c.38.2.78.37 1.2.5l.9 2.1H12l.9-2.1c.42-.13.82-.3 1.2-.5l2.12.85 2.03-2.03-.85-2.12c.2-.38.37-.78.5-1.2l2.1-.9V12Z" /></svg>
      </button>
      {open ? (
        <AccessibleDialog title="Provider settings" eyebrow="Local configuration" description="Configure local fixtures or one server-held OpenAI session. Browser state never receives the provider key." onClose={close} pending={pending} initialFocusRef={keyRef}>
            <button type="button" className="text-button dialog-close" onClick={close} disabled={pending}>Close</button>
            {loading ? <p className="settings-status" role="status"><span className="status-dot" />Loading local settings…</p> : null}
            {!loading && loadError ? (
              <div className="settings-load-error" role="alert">
                <strong>Settings are unavailable.</strong>
                <p>{loadError}</p>
                <button type="button" onClick={() => void loadSettings()}>Retry settings</button>
              </div>
            ) : null}
            {!loading && !loadError && catalog ? <>
              <p className="settings-status" role="status"><span className={keyStatus.configured ? "status-dot configured" : "status-dot"} />{keyStatus.configured ? `Key configured via ${keyStatus.source}.` : "No provider key configured."}</p>
              <form onSubmit={(event) => void saveKey(event)}>
                <label htmlFor="provider-key">OpenAI API key</label>
                <div className="key-row"><input ref={keyRef} id="provider-key" type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Enter for this server session" minLength={20} required /><button type="submit" disabled={pending || !csrfToken}>Use key</button></div>
                <p className="field-help">Held in server memory only. It is never stored in the browser or database.</p>
              </form>
              <div className="model-grid">
                <label>Provider<select value={provider} onChange={(event) => setProvider(event.target.value as ProviderMode)}><option value="fixture">Local fixtures</option><option value="openai">Live OpenAI</option></select></label>
                <label>Model<select value={model} onChange={(event) => { const next = event.target.value; setModel(next); const capability = catalog.models.find((entry) => entry.id === next); if (capability && !capability.supportedEfforts.some((entry) => entry === effort)) setEffort(capability.supportedEfforts[0] ?? ""); }}>{catalog.models.map((entry) => <option key={entry.id} value={entry.id}>{entry.displayName}</option>)}</select></label>
                <label>Reasoning effort<select value={effort} onChange={(event) => setEffort(event.target.value)}>{selectedModel?.supportedEfforts.map((entry) => <option key={entry} value={entry}>{entry}</option>)}</select></label>
                <label>Mode<select value={mode} onChange={(event) => setMode(event.target.value as "standard" | "pro")}>{selectedModel?.supportedModes.map((entry) => <option key={entry} value={entry}>{entry === "pro" ? "Pro" : "Standard"}</option>)}</select></label>
              </div>
              <p className="field-help">Local fixtures are deterministic and make no provider calls. Live OpenAI uses the server-held key and the exact configuration shown here.</p>
              {mode === "pro" ? <p className="pro-warning"><strong>Pro requires confirmation each time.</strong> It can take longer and may cost more. A confirmation applies to one exact operation only.</p> : null}
              <div className="settings-footer">
                <div className="settings-footer-actions">
                  <button className="settings-apply" type="button" onClick={() => void applyConfiguration()} disabled={pending || !csrfToken || !model || !effort}>
                    <span>Apply configuration</span>
                    <span className="settings-apply-mark" aria-hidden="true" />
                  </button>
                  <button className="text-button danger" type="button" onClick={() => void forgetKey()} disabled={pending || !keyStatus.configured || !csrfToken}>Forget in-memory key</button>
                </div>
                <p aria-live="polite">{message}</p>
              </div>
            </> : null}
        </AccessibleDialog>
      ) : null}
    </>
  );
}

async function fetchSettingsJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store" });
  if (!response.ok) {
    let failure: SettingsFailure = {};
    try { failure = await response.json() as SettingsFailure; } catch { /* Sanitized fallback below. */ }
    throw new SettingsRequestError(failure);
  }
  return response.json() as Promise<T>;
}

function isNotReadyFailure(reason: unknown): boolean {
  return reason instanceof SettingsRequestError && reason.failure.code === "not_ready";
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

class SettingsRequestError extends Error {
  constructor(readonly failure: SettingsFailure) {
    super(failure.message ?? "Settings request failed.");
    this.name = "SettingsRequestError";
  }
}

function settingsLoadMessage(reason: unknown): string {
  if (reason instanceof SettingsRequestError && reason.failure.code === "not_ready") {
    return reason.failure.message ?? "Local study data is not ready. Run pnpm data:doctor in this project terminal, then follow the reported recovery step.";
  }
  return "Settings could not be loaded. Check that the local server is running, then retry.";
}
