// @vitest-environment jsdom
import { useState, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PresentationProjection, PresentationRoute, PublicInstructionPlan, PublicResourceCollection } from "@atlas/contracts";
import { InstructionWorkspace } from "./InstructionWorkspace.js";
import { ResourceExplorer } from "./resource-explorer.js";

const flowCapture = vi.hoisted(() => vi.fn());
const atlasCapture = vi.hoisted(() => vi.fn());
vi.mock("./FlowJourney.js", () => ({
  FlowJourney: (props: { activePanel: ReactNode; activePanelEntityId: string }) => {
    flowCapture(props);
    return <section data-testid="flow-journey"><div data-testid="flow-active-panel">{props.activePanel}</div></section>;
  }
}));
vi.mock("./AtlasOverview.js", () => ({
  AtlasOverview: (props: { returnView: "flow" | "classic" | "outline"; onViewChange: (view: "flow" | "classic" | "outline") => void }) => {
    atlasCapture(props);
    return <section data-testid="atlas-overview"><button type="button" onClick={() => props.onViewChange(props.returnView)}>Return to current work</button></section>;
  }
}));

beforeEach(() => {
  flowCapture.mockClear();
  atlasCapture.mockClear();
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("InstructionWorkspace resource projection parity", () => {
  it("dispatches only one canonical action while the first instruction response is in flight", async () => {
    let resolveRequest: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { resolveRequest = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness onResourceRequest={vi.fn()} />);

    const response = screen.getByRole("textbox", { name: "Your response" });
    fireEvent.change(response, { target: { value: "The invariant remains fixed across both cases." } });
    const form = response.closest("form");
    if (!(form instanceof HTMLFormElement)) throw new Error("Instruction response form missing");
    fireEvent.submit(form);
    fireEvent.submit(form);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const completedStep = { ...instructionPlan().steps[0]!, status: "completed" as const };
    resolveRequest?.(new Response(JSON.stringify({
      plan: { ...instructionPlan(), studyVersion: 10, status: "complete", currentStepId: null, steps: [completedStep] },
      feedback: null
    }), { status: 200, headers: { "content-type": "application/json" } }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Ready for an evidence checkpoint." })).toBeVisible());
  });

  it("preserves the parent-owned collection and response draft across Classic, Outline, and Flow without giving resources layout identity", async () => {
    const onResourceRequest = vi.fn();
    render(<Harness onResourceRequest={onResourceRequest} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Your response" }), { target: { value: "PARENT_DRAFT" } });
    openExplorer(document.body);
    expect(screen.getByText("cite_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBeVisible();
    expect(screen.getByText(/never count as an answer, attempt, or demonstration/i)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Outline" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Outline" })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByRole("textbox", { name: "Your response" })).toHaveValue("PARENT_DRAFT");
    expect(screen.getAllByText("Grounded resources")).toHaveLength(1);
    expect(screen.getByText("cite_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Flow" }));
    const activePanel = await screen.findByTestId("flow-active-panel");
    expect(within(activePanel).getByRole("textbox", { name: "Your response" })).toHaveValue("PARENT_DRAFT");
    expect(within(activePanel).getByText("Grounded resources")).toBeVisible();
    openExplorer(activePanel);
    expect(within(activePanel).getByText("cite_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBeVisible();
    expect(screen.getAllByText("Grounded resources")).toHaveLength(1);

    const flowProps = flowCapture.mock.calls.at(-1)?.[0] as { activePanelEntityId: string; resourceExplorer?: unknown } | undefined;
    expect(flowProps?.activePanelEntityId).toBe("00000000-0000-4000-8000-000000000204");
    expect(flowProps).not.toHaveProperty("resourceExplorer");

    fireEvent.click(screen.getByRole("button", { name: "Classic" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Your response" })).toHaveValue("PARENT_DRAFT"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Classic" })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByText("Grounded resources")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
    await screen.findByTestId("atlas-overview");
    expect(screen.queryByRole("textbox", { name: "Your response" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Return to current work" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Your response" })).toHaveValue("PARENT_DRAFT"));
    expect(atlasCapture.mock.calls.at(-1)?.[0]).toMatchObject({ returnView: "classic" });
    expect(onResourceRequest).not.toHaveBeenCalled();
  });
});

function Harness({ onResourceRequest }: { onResourceRequest: ReturnType<typeof vi.fn> }) {
  const [route, setRoute] = useState<PresentationRoute>("classic");
  const [projection, setProjection] = useState<PresentationProjection>("guided");
  const [collection] = useState(resourceCollection());
  return (
    <InstructionWorkspace
      initialPlan={instructionPlan()}
      csrfToken="csrf"
      selectedRoute={route}
      selectedProjection={projection}
      onPresentationRouteChange={(next) => { setRoute(next); setProjection(next === "flow" ? "flow_journey" : "guided"); return Promise.resolve(10); }}
      onPresentationProjectionChange={(next) => { setProjection(next); return Promise.resolve(10); }}
      onVersionChange={() => undefined}
      onBeginAssessment={() => Promise.resolve()}
      onReviseSource={() => undefined}
      resourceExplorer={<ResourceExplorer collection={collection} onRequest={onResourceRequest} />}
    />
  );
}

function openExplorer(scope: HTMLElement): void {
  const heading = within(scope).getByText("Grounded resources");
  const summary = heading.closest("summary");
  if (!(summary instanceof HTMLElement)) throw new Error("Resource Explorer summary missing");
  const details = summary.parentElement;
  if (details instanceof HTMLDetailsElement && details.open) return;
  fireEvent.click(summary);
}

function instructionPlan(): PublicInstructionPlan {
  const stepId = "00000000-0000-4000-8000-000000000204";
  return {
    id: "00000000-0000-4000-8000-000000000201",
    studyId: "00000000-0000-4000-8000-000000000202",
    studyVersion: 9,
    objectiveId: "00000000-0000-4000-8000-000000000203",
    route: "conceptual_causal",
    routeBasis: "Use one causal comparison.",
    title: "Invariant reasoning route",
    status: "active",
    currentStepId: stepId,
    steps: [{
      id: stepId,
      sequence: 1,
      kind: "guided_completion",
      title: "Compare the invariant",
      purpose: "Explain what stays unchanged.",
      whyNext: "This isolates the governing relationship.",
      status: "ready",
      content: [{ kind: "paragraph", text: "Compare the two cases without changing the target." }],
      task: { prompt: "What remains invariant?", inputMode: "plain_text", taskModel: "transfer", sourceQuestion: false, solutionAvailable: false, solutionRevealed: false },
      assistanceLevel: "independent",
      availableSupport: ["neutral_clarification"],
      attemptCount: 0,
      eligibleForIndependentEvidence: false,
      lastFeedback: null,
      differentExamples: []
    }],
    selectedView: "guided",
    sourceSolutionBoundary: { attempted: false, explicitlyRequested: false, subsequentWorkIndependent: true },
    learnerStatusClaim: null,
    updatedAt: "2026-07-16T12:00:00.000Z"
  };
}

function resourceCollection(): PublicResourceCollection {
  return {
    schemaVersion: "resource-collection.v1",
    collectionId: "00000000-0000-4000-8000-000000000211",
    resumeBinding: null,
    studyId: "00000000-0000-4000-8000-000000000202",
    objectiveId: "00000000-0000-4000-8000-000000000203",
    status: "complete",
    unavailableReason: null,
    recommendation: {
      schemaVersion: "grounded-resource.v1",
      id: "00000000-0000-4000-8000-000000000212",
      objectiveId: "00000000-0000-4000-8000-000000000203",
      citationId: "cite_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      kind: "article",
      title: "Grounded invariant reference",
      url: "https://resources.example.org/invariant",
      sourceLabel: "Example library",
      availability: "unknown",
      availabilityCheckedAt: null,
      recommendationBasis: "Matches the confirmed objective.",
      reviewedMedia: null,
      evidenceEligible: false
    },
    alternatives: [],
    updatedAt: "2026-07-16T12:00:00.000Z",
    evidenceEligible: false
  };
}
