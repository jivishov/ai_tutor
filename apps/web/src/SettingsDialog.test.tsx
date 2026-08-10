// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as axeCore from "axe-core";
import { SettingsDialog } from "./SettingsDialog.js";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Settings dialog", () => {
  it("loads catalog controls, clears the key immediately, and keeps secrets out of the DOM", async () => {
    const canary = "sk-test-UI-SECRET-CANARY-abcdefghijklmnopqrstuvwxyz";
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/session")) return response({ csrfToken: "csrf-token" });
      if (url.endsWith("key-status")) return response({ configured: false, source: "none" });
      if (url.endsWith("model-configuration")) return response({ provider: "fixture", model: "catalog-model", effort: "xhigh", mode: "standard", catalogRevision: "test" });
      if (url.endsWith("catalog")) return response({
        revision: "test",
        defaultConfiguration: { model: "catalog-model", effort: "xhigh", mode: "standard" },
        models: [{ id: "catalog-model", displayName: "Catalog Model", supportedInputs: ["text"], supportedEfforts: ["xhigh"], supportedModes: ["standard", "pro"], supportsStructuredOutput: true, supportsWebSearch: false, requiresConfirmationByMode: { standard: false, pro: true } }]
      });
      if (url.endsWith("/api/settings/key") && init?.method === "POST") return new Response(null, { status: 204 });
      throw new Error(`Unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });

    render(<SettingsDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    const input = await screen.findByLabelText("OpenAI API key");
    fireEvent.change(input, { target: { value: canary } });
    fireEvent.click(screen.getByRole("button", { name: "Use key" }));
    expect(input).toHaveProperty("value", "");
    await waitFor(() => expect(screen.getByText("Key ready. Live OpenAI is now selected.")).toBeInstanceOf(HTMLElement));
    expect(screen.getByLabelText("Provider")).toHaveValue("openai");
    expect(document.body.textContent).not.toContain(canary);
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(post?.[1]?.body).toContain(canary);
    expect((await axeCore.run(document.body, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });

  it("closes on Escape and restores focus to its trigger", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/session")) return response({ csrfToken: "csrf-token" });
      if (url.endsWith("key-status")) return response({ configured: false, source: "none" });
      if (url.endsWith("model-configuration")) return response({ provider: "fixture", model: "catalog-model", effort: "medium", mode: "standard", catalogRevision: "test" });
      return response({ revision: "test", defaultConfiguration: { model: "catalog-model", effort: "medium", mode: "standard" }, models: [{ id: "catalog-model", displayName: "Catalog Model", supportedInputs: ["text"], supportedEfforts: ["medium"], supportedModes: ["standard"], supportsStructuredOutput: true, supportsWebSearch: false, requiresConfirmationByMode: { standard: false, pro: true } }] });
    }));
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });
    render(<SettingsDialog />);
    const trigger = screen.getByRole("button", { name: "Open settings" });
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("shows a retryable readiness error instead of rendering an invalid catalog", async () => {
    let ready = false;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      if (!ready) return new Response(JSON.stringify({ code: "not_ready", status: "not_ready", reasons: ["data_root_conflict"] }), { status: 503, headers: { "content-type": "application/json" } });
      const url = String(input);
      if (url.endsWith("/api/session")) return response({ csrfToken: "csrf-token" });
      if (url.endsWith("key-status")) return response({ configured: false, source: "none" });
      if (url.endsWith("model-configuration")) return response({ provider: "fixture", model: "catalog-model", effort: "medium", mode: "standard", catalogRevision: "test" });
      return response({ revision: "test", defaultConfiguration: { model: "catalog-model", effort: "medium", mode: "standard" }, models: [{ id: "catalog-model", displayName: "Catalog Model", supportedInputs: ["text"], supportedEfforts: ["medium"], supportedModes: ["standard"], supportsStructuredOutput: true, supportsWebSearch: false, requiresConfirmationByMode: { standard: false, pro: true } }] });
    }));
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });

    render(<SettingsDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Settings are unavailable.");
    expect(alert.textContent).toContain("Run pnpm data:doctor");
    expect(screen.queryByLabelText("OpenAI API key")).toBeNull();

    ready = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry settings" }));
    expect(await screen.findByLabelText("OpenAI API key")).toBeInstanceOf(HTMLInputElement);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("recovers automatically when the server restarts during the first settings request", async () => {
    let requestCount = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      requestCount += 1;
      if (requestCount <= 4) throw new TypeError("fetch failed");
      const url = String(input);
      if (url.endsWith("/api/session")) return response({ csrfToken: "csrf-token" });
      if (url.endsWith("key-status")) return response({ configured: false, source: "none" });
      if (url.endsWith("model-configuration")) return response({ provider: "fixture", model: "catalog-model", effort: "medium", mode: "standard", catalogRevision: "test" });
      return response({ revision: "test", defaultConfiguration: { model: "catalog-model", effort: "medium", mode: "standard" }, models: [{ id: "catalog-model", displayName: "Catalog Model", supportedInputs: ["text"], supportedEfforts: ["medium"], supportedModes: ["standard"], supportsStructuredOutput: true, supportsWebSearch: false, requiresConfirmationByMode: { standard: false, pro: true } }] });
    }));
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });

    render(<SettingsDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));

    expect(await screen.findByLabelText("OpenAI API key")).toBeInstanceOf(HTMLInputElement);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(requestCount).toBe(8);
  });
});

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}
