// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AtlasOverviewLayoutProvider, useAtlasOverviewLayoutManager } from "./atlas-overview-layout-manager.js";

const emptyPreference = {
  schemaVersion: "atlas-overview-layout.v1" as const,
  nodeRects: {},
  viewport: { x: 0, y: 0, zoom: 1 },
  collapsedRegionIds: ["history", "explore"],
  focusedNodeId: null
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Atlas Overview layout manager", () => {
  it("keeps later optimistic moves visible while an earlier save response settles", async () => {
    const patches: Array<Deferred<Response>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method || init.method === "GET") return json({ layoutRevision: 0, preference: emptyPreference });
      const pending = deferred<Response>();
      patches.push(pending);
      return pending.promise;
    }));

    render(<AtlasOverviewLayoutProvider studyId="study-a" csrfToken="csrf" enabled><Harness /></AtlasOverviewLayoutProvider>);
    await screen.findByText('0:{}');
    fireEvent.click(screen.getByRole("button", { name: "Move A" }));
    await waitFor(() => expect(patches).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Move B" }));
    expect(screen.getByTestId("envelope")).toHaveTextContent('"atlas:instruction:a"');
    expect(screen.getByTestId("envelope")).toHaveTextContent('"atlas:instruction:b"');

    await act(async () => patches[0]!.resolve(json({
      layoutRevision: 1,
      preference: { ...emptyPreference, nodeRects: { "atlas:instruction:a": rect(24) } }
    })));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(screen.getByTestId("envelope")).toHaveTextContent('"atlas:instruction:b"');

    await act(async () => patches[1]!.resolve(json({
      layoutRevision: 2,
      preference: { ...emptyPreference, nodeRects: { "atlas:instruction:a": rect(24), "atlas:instruction:b": rect(48) } }
    })));
    await screen.findByText("saved");
    expect(screen.getByTestId("envelope")).toHaveTextContent('"atlas:instruction:a"');
    expect(screen.getByTestId("envelope")).toHaveTextContent('"atlas:instruction:b"');
  });

  it("ignores a stale save response after the provider changes studies", async () => {
    const stalePatch = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PATCH") return stalePatch.promise;
      if (url.includes("study-b")) return json({ layoutRevision: 7, preference: { ...emptyPreference, nodeRects: { "atlas:instruction:b": rect(70) } } });
      return json({ layoutRevision: 0, preference: emptyPreference });
    }));

    const view = render(<AtlasOverviewLayoutProvider studyId="study-a" csrfToken="csrf" enabled><Harness /></AtlasOverviewLayoutProvider>);
    await screen.findByText('0:{}');
    fireEvent.click(screen.getByRole("button", { name: "Move A" }));
    await waitFor(() => expect(screen.getByText("pending")).toBeVisible());
    view.rerender(<AtlasOverviewLayoutProvider studyId="study-b" csrfToken="csrf" enabled><Harness /></AtlasOverviewLayoutProvider>);
    await waitFor(() => expect(screen.getByTestId("envelope")).toHaveTextContent('7:{"atlas:instruction:b"'));

    await act(async () => stalePatch.resolve(json({ layoutRevision: 1, preference: { ...emptyPreference, nodeRects: { "atlas:instruction:a": rect(24) } } })));
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(screen.getByTestId("envelope")).toHaveTextContent('7:{"atlas:instruction:b"');
    expect(screen.getByTestId("envelope")).not.toHaveTextContent('"atlas:instruction:a"');
  });
});

function Harness() {
  const manager = useAtlasOverviewLayoutManager();
  const summary = manager.envelope ? `${manager.envelope.layoutRevision}:${JSON.stringify(manager.envelope.preference.nodeRects)}` : "none";
  return <><output data-testid="envelope">{summary}</output><span>{manager.saveState}</span><button type="button" onClick={() => manager.commit([{ kind: "set_node_rect", nodeId: "atlas:instruction:a", rect: rect(24) }])}>Move A</button><button type="button" onClick={() => manager.commit([{ kind: "set_node_rect", nodeId: "atlas:instruction:b", rect: rect(48) }])}>Move B</button></>;
}

function rect(x: number) {
  return { x, y: 12, width: 232, height: 132 };
}

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
}

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => { resolve = next; });
  return { promise, resolve };
}
