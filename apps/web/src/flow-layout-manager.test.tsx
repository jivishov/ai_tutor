// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useFlowLayoutManager } from "./flow-layout-context.js";
import { FlowLayoutProvider } from "./flow-layout-manager.js";

const emptyPreference = {
  schemaVersion: "flow-layout.v1" as const,
  nodeRects: {},
  manualSizedNodeIds: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  collapsedRegionIds: ["earlier-completed"],
  focusedNodeId: null
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Flow layout manager", () => {
  it("keeps later optimistic moves visible while an earlier save response settles", async () => {
    const patches: Array<Deferred<Response>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method || init.method === "GET") return json({ layoutRevision: 0, preference: emptyPreference });
      const pending = deferred<Response>();
      patches.push(pending);
      return pending.promise;
    }));

    render(<FlowLayoutProvider studyId="study-a" csrfToken="csrf"><Harness /></FlowLayoutProvider>);
    await screen.findByText("0:{}");
    fireEvent.click(screen.getByRole("button", { name: "Move A" }));
    await waitFor(() => expect(patches).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Move B" }));
    expect(screen.getByTestId("envelope")).toHaveTextContent('"flow:a"');
    expect(screen.getByTestId("envelope")).toHaveTextContent('"flow:b"');

    await act(async () => patches[0]!.resolve(json({
      layoutRevision: 1,
      preference: { ...emptyPreference, nodeRects: { "flow:a": rect(24) } }
    })));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(screen.getByTestId("envelope")).toHaveTextContent('"flow:b"');

    await act(async () => patches[1]!.resolve(json({
      layoutRevision: 2,
      preference: { ...emptyPreference, nodeRects: { "flow:a": rect(24), "flow:b": rect(48) } }
    })));
    await screen.findByText("saved");
    expect(screen.getByTestId("envelope")).toHaveTextContent('"flow:a"');
    expect(screen.getByTestId("envelope")).toHaveTextContent('"flow:b"');
  });

  it("ignores a stale save response after the provider changes studies", async () => {
    const stalePatch = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PATCH") return stalePatch.promise;
      if (url.includes("study-b")) return json({ layoutRevision: 7, preference: { ...emptyPreference, nodeRects: { "flow:b": rect(70) } } });
      return json({ layoutRevision: 0, preference: emptyPreference });
    }));

    const view = render(<FlowLayoutProvider studyId="study-a" csrfToken="csrf"><Harness /></FlowLayoutProvider>);
    await screen.findByText("0:{}");
    fireEvent.click(screen.getByRole("button", { name: "Move A" }));
    await waitFor(() => expect(screen.getByText("pending")).toBeVisible());
    view.rerender(<FlowLayoutProvider studyId="study-b" csrfToken="csrf"><Harness /></FlowLayoutProvider>);
    await waitFor(() => expect(screen.getByTestId("envelope")).toHaveTextContent('7:{"flow:b"'));

    await act(async () => stalePatch.resolve(json({ layoutRevision: 1, preference: { ...emptyPreference, nodeRects: { "flow:a": rect(24) } } })));
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(screen.getByTestId("envelope")).toHaveTextContent('7:{"flow:b"');
    expect(screen.getByTestId("envelope")).not.toHaveTextContent('"flow:a"');
  });

  it("preserves a move queued immediately after reset as a separate save", async () => {
    const patches: Array<{ body: { operations: Array<{ kind: string; nodeId?: string }> }; response: Deferred<Response> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method || init.method === "GET") return json({ layoutRevision: 0, preference: emptyPreference });
      const response = deferred<Response>();
      patches.push({ body: JSON.parse(String(init.body)) as { operations: Array<{ kind: string; nodeId?: string }> }, response });
      return response.promise;
    }));

    render(<FlowLayoutProvider studyId="study-a" csrfToken="csrf"><Harness /></FlowLayoutProvider>);
    await screen.findByText("0:{}");
    fireEvent.click(screen.getByRole("button", { name: "Reset then move B" }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]!.body.operations).toEqual([{ kind: "reset_layout" }]);

    await act(async () => patches[0]!.response.resolve(json({ layoutRevision: 1, preference: emptyPreference })));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]!.body.operations).toEqual([{ kind: "set_node_rect", nodeId: "flow:b", rect: rect(48) }]);
    await act(async () => patches[1]!.response.resolve(json({
      layoutRevision: 2,
      preference: { ...emptyPreference, nodeRects: { "flow:b": rect(48) } }
    })));
    await screen.findByText("saved");
    expect(screen.getByTestId("envelope")).toHaveTextContent('"flow:b"');
  });
});

function Harness() {
  const manager = useFlowLayoutManager();
  const summary = manager.envelope ? `${manager.envelope.layoutRevision}:${JSON.stringify(manager.envelope.preference.nodeRects)}` : "none";
  return <><output data-testid="envelope">{summary}</output><span>{manager.saveState}</span><button type="button" onClick={() => manager.commit([{ kind: "set_node_rect", nodeId: "flow:a", rect: rect(24) }])}>Move A</button><button type="button" onClick={() => manager.commit([{ kind: "set_node_rect", nodeId: "flow:b", rect: rect(48) }])}>Move B</button><button type="button" onClick={() => { manager.commit([{ kind: "reset_layout" }]); manager.commit([{ kind: "set_node_rect", nodeId: "flow:b", rect: rect(48) }]); }}>Reset then move B</button></>;
}

function rect(x: number) {
  return { x, y: 12, width: 320, height: 180 };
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
