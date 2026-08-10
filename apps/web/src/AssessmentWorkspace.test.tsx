// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as axeCore from "axe-core";
import { useState, type ReactNode } from "react";
import type { PresentationProjection, PresentationRoute, PublicAssessmentSession, PublicResourceCollection } from "@atlas/contracts";
import { AssessmentWorkspace } from "./AssessmentWorkspace.js";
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

afterEach(() => {
  cleanup();
  flowCapture.mockClear();
  atlasCapture.mockClear();
  vi.unstubAllGlobals();
});

describe("assessment workspace", () => {
  it("keeps current checkpoint, feedback challenge, and evidence decision available in Guided Study and Outline", () => {
    render(<AssessmentWorkspace initialSession={sessionFixture()} csrfToken="csrf" selectedRoute="classic" onPresentationRouteChange={() => Promise.resolve(9)} onVersionChange={() => undefined} onReviseSource={() => undefined} />);
    expect(screen.getByRole("heading", { name: "symbolic relationship" })).toBeInstanceOf(HTMLElement);
    expect((screen.getByRole("button", { name: "Ask about this node" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getAllByRole("button", { name: "Challenge this evaluation" }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Outline" }));
    expect(screen.getByRole("list", { name: "Sequential checkpoint outline" })).toBeInstanceOf(HTMLElement);
    expect(screen.getByRole("button", { name: "Evaluate this response" })).toBeInstanceOf(HTMLElement);
    expect((screen.getByRole("button", { name: "Ask about this node" }) as HTMLButtonElement).disabled).toBe(false);
    expect(document.body.textContent).not.toMatch(/answerKey|privateRubric|providerFileId|mastery percentage/i);
  });

  it("has no detectable axe violations", async () => {
    const { container } = render(<AssessmentWorkspace initialSession={sessionFixture()} csrfToken="csrf" selectedRoute="classic" onPresentationRouteChange={() => Promise.resolve(9)} onVersionChange={() => undefined} onReviseSource={() => undefined} />);
    const results = await axeCore.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations).toEqual([]);
  });

  it("records non-evidentiary confidence before enabling a delayed-review response", async () => {
    const delayed = delayedSessionFixture("awaiting_confidence");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(delayedSessionFixture("awaiting_response")), { status: 200, headers: { "content-type": "application/json" } })));
    render(<AssessmentWorkspace initialSession={delayed} csrfToken="csrf" selectedRoute="classic" onPresentationRouteChange={() => Promise.resolve(9)} onVersionChange={() => undefined} onReviseSource={() => undefined} />);

    expect(screen.getByRole("group", { name: "Before answering, how confident are you?" })).toBeInstanceOf(HTMLElement);
    expect(screen.queryByRole("button", { name: "Evaluate this response" })).toBeNull();
    expect(screen.queryByLabelText("Evidence ledger")).toBeNull();
    expect((screen.getByRole("button", { name: "Ask about this node" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/stays unavailable until the uncued delayed-review response is submitted/i)).toBeInstanceOf(HTMLElement);
    expect(screen.getByText(/never changes scoring, routing, status, or the next task/i)).toBeInstanceOf(HTMLElement);
    fireEvent.click(screen.getByRole("radio", { name: "Fairly confident" }));
    fireEvent.click(screen.getByRole("button", { name: "Record confidence and enable response" }));

    expect(await screen.findByRole("button", { name: "Evaluate this response" })).toBeInstanceOf(HTMLElement);
  });

  it("preserves assessment drafts while withholding explanatory resources from an independent item in every projection", async () => {
    const onResourceRequest = vi.fn();
    render(<AssessmentHarness session={sessionFixture()} onResourceRequest={onResourceRequest} />);

    fireEvent.change(screen.getByLabelText(/Work the fresh task/), { target: { value: "ASSESSMENT_DRAFT" } });
    expect(screen.queryByText("Grounded resources")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Outline" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Outline" })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByLabelText(/Work the fresh task/)).toHaveValue("ASSESSMENT_DRAFT");
    expect(screen.queryByText("Grounded resources")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Flow" }));
    await screen.findByTestId("flow-active-panel");
    expect(screen.queryByText("Grounded resources")).toBeNull();
    expect(screen.getByLabelText(/Work the fresh task/)).toHaveValue("ASSESSMENT_DRAFT");
    const flowProps = flowCapture.mock.calls.at(-1)?.[0] as { activePanelEntityId: string; resourceExplorer?: unknown } | undefined;
    expect(flowProps?.activePanelEntityId).toBe("00000000-0000-4000-8000-000000000004");
    expect(flowProps).not.toHaveProperty("resourceExplorer");
    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
    await screen.findByTestId("atlas-overview");
    expect(screen.queryByLabelText(/Work the fresh task/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Return to current work" }));
    expect(await screen.findByLabelText(/Work the fresh task/)).toHaveValue("ASSESSMENT_DRAFT");
    expect(atlasCapture.mock.calls.at(-1)?.[0]).toMatchObject({ returnView: "flow" });
    expect(onResourceRequest).not.toHaveBeenCalled();
  });

  it("keeps the parent-owned resource collection projection-neutral after the independent item is complete", async () => {
    const onResourceRequest = vi.fn();
    render(<AssessmentHarness session={demonstratedSessionFixture()} onResourceRequest={onResourceRequest} />);

    fireEvent.click(screen.getByText("Grounded resources").closest("summary")!);
    expect(screen.getByText("cite_ffffffffffffffffffffffffffffffff")).toBeInstanceOf(HTMLElement);
    expect(screen.getByText(/never count as an answer, attempt, or demonstration/i)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Outline" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Outline" })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getAllByText("Grounded resources")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Flow" }));
    const activePanel = await screen.findByTestId("flow-active-panel");
    expect(activePanel).toContainElement(screen.getByText("Grounded resources"));
    const flowProps = flowCapture.mock.calls.at(-1)?.[0] as { activePanelEntityId: string; resourceExplorer?: unknown } | undefined;
    expect(flowProps?.activePanelEntityId).toBe("00000000-0000-4000-8000-000000000003");
    expect(flowProps).not.toHaveProperty("resourceExplorer");
    expect(onResourceRequest).not.toHaveBeenCalled();
  });

  it("withholds resources throughout delayed pre-response retrieval in Classic, Outline, and Flow", async () => {
    render(<AssessmentHarness session={delayedSessionFixture("awaiting_confidence")} onResourceRequest={vi.fn()} />);
    expect(screen.queryByText("Grounded resources")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Outline" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Outline" })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.queryByText("Grounded resources")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Flow" }));
    await screen.findByTestId("flow-active-panel");
    expect(screen.queryByText("Grounded resources")).toBeNull();
  });

  it.each(["paused", "enough_for_now"] as const)("keeps resources withheld while an independent item is %s", async (status) => {
    render(<AssessmentHarness session={{ ...sessionFixture(), status }} onResourceRequest={vi.fn()} />);
    expect(screen.queryByText("Grounded resources")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Outline" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Outline" })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.queryByText("Grounded resources")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Flow" }));
    await screen.findByTestId("flow-active-panel");
    expect(screen.queryByText("Grounded resources")).toBeNull();
  });
});

function AssessmentHarness({ session, onResourceRequest }: { session: PublicAssessmentSession; onResourceRequest: ReturnType<typeof vi.fn> }) {
  const [route, setRoute] = useState<PresentationRoute>("classic");
  const [projection, setProjection] = useState<PresentationProjection>("guided");
  const [collection] = useState(resourceCollectionFixture());
  return <AssessmentWorkspace initialSession={session} csrfToken="csrf" selectedRoute={route} selectedProjection={projection} onPresentationRouteChange={(next) => { setRoute(next); setProjection(next === "flow" ? "flow_journey" : "guided"); return Promise.resolve(9); }} onPresentationProjectionChange={(next) => { setProjection(next); return Promise.resolve(9); }} onVersionChange={() => undefined} onReviseSource={() => undefined} resourceExplorer={<ResourceExplorer collection={collection} onRequest={onResourceRequest} />} />;
}

function resourceCollectionFixture(): PublicResourceCollection {
  const objectiveId = "00000000-0000-4000-8000-000000000002";
  return {
    schemaVersion: "resource-collection.v1",
    collectionId: "00000000-0000-4000-8000-000000000009",
    resumeBinding: null,
    studyId: "00000000-0000-4000-8000-000000000001",
    objectiveId,
    status: "complete",
    unavailableReason: null,
    recommendation: { schemaVersion: "grounded-resource.v1", id: "00000000-0000-4000-8000-000000000010", objectiveId, citationId: "cite_ffffffffffffffffffffffffffffffff", kind: "reference", title: "Optional grounded reference", url: "https://resources.example.org/checkpoint", sourceLabel: "Example library", availability: "unknown", availabilityCheckedAt: null, recommendationBasis: "Matches the confirmed objective.", reviewedMedia: null, evidenceEligible: false },
    alternatives: [],
    updatedAt: "2026-07-16T12:00:00.000Z",
    evidenceEligible: false
  };
}

function delayedSessionFixture(stage: "awaiting_confidence" | "awaiting_response"): PublicAssessmentSession {
  const session = sessionFixture();
  return {
    ...session,
    reviewNumber: 1,
    delayedRetrievalStage: stage,
    objectiveId: null,
    instructionPlanId: null,
    confidenceJudgment: stage === "awaiting_response" ? {
      id: "00000000-0000-4000-8000-000000000007",
      artifactVersion: 1,
      choice: "fairly_confident",
      evidenceEligible: false,
      recordedAt: "2026-07-14T00:00:00.000Z"
    } : null,
    items: session.items.map((item) => ({ ...item, objectiveId: null, facetIds: [], hintAvailable: false, revealedHint: null })),
    feedback: [],
    decision: { ...session.decision, supportedFacets: [], unresolvedFacets: [], evidenceProvenance: [], assistanceHistory: [] }
  };
}

function demonstratedSessionFixture(): PublicAssessmentSession {
  const session = sessionFixture();
  return {
    ...session,
    status: "demonstrated_now",
    currentItemId: null,
    items: session.items.map((item) => ({ ...item, status: "complete" })),
    decision: {
      ...session.decision,
      evidenceState: "demonstrated_now",
      statusLabel: "Demonstrated now",
      supportedFacets: session.decision.unresolvedFacets,
      unresolvedFacets: [],
      delayedReviewScheduled: true
    }
  };
}

function sessionFixture(): PublicAssessmentSession {
  const studyId = "00000000-0000-4000-8000-000000000001";
  const objectiveId = "00000000-0000-4000-8000-000000000002";
  const assessmentId = "00000000-0000-4000-8000-000000000003";
  const itemId = "00000000-0000-4000-8000-000000000004";
  const evidenceId = "00000000-0000-4000-8000-000000000005";
  const facetId = `${objectiveId}:method`;
  return {
    id: assessmentId,
    studyId,
    studyVersion: 8,
    objectiveId,
    instructionPlanId: "00000000-0000-4000-8000-000000000006",
  reviewNumber: null,
  delayedRetrievalStage: null,
  confidenceJudgment: null,
    status: "active",
    selectedView: "guided",
    roundNumber: 1,
    minimumItems: 3,
    maximumItems: 3,
    itemsAnsweredThisRound: 1,
    currentItemId: itemId,
    items: [{
      id: itemId, sequence: 2, roundNumber: 1, objectiveId, facetIds: [facetId], taskModel: "transfer", contextFamily: "fresh-calibration",
      prompt: "Rearrange a fresh calibration relationship and justify each reversible operation.", responseFormat: "math_text", options: [], inputLabel: "Work the fresh task",
      inputHelp: "Plain text is accepted.", representation: "symbolic relationship", accessibleAlternative: "The relationship is written completely in plain text.", status: "ready",
      assistanceLevel: "independent", hintAvailable: true, revealedHint: null, attemptCount: 0, eligibleForIndependentEvidence: true
    }],
    feedback: [{
      evidenceId, itemId, result: "partially_supported", scoringStatus: "valid", preserved: "A relevant relationship is present.", exactMismatch: "The justification is not explicit.",
      smallestUsefulCue: "Name why the operation applies to both sides.", revisionInvitation: "Revise once or continue to a fresh task.",
      criterionEvidence: [{ criterionId: "criterion", description: "Apply and justify the relationship.", judgment: "partially_supported", learnerFacingFeedback: "The link to the invariant is incomplete." }],
      decisiveEvidenceEligible: false, eligibilityExplanation: "A revision is practice, not fresh evidence.", challengeAvailable: true, recordedAt: "2026-07-14T00:00:00.000Z"
    }],
    remediationCycleCount: 0,
    remediation: null,
    decision: {
      evidenceState: "learning", statusLabel: "Evidence still developing", supportedFacets: [],
      unresolvedFacets: [{ id: facetId, claim: "Justify equivalent operations.", reasons: ["More independent fresh tasks are needed."] }],
      assistanceHistory: ["Independent checkpoint work recorded"],
      evidenceProvenance: [{ evidenceId, itemId, facetIds: [facetId], taskModel: "transfer", contextFamily: "fresh-calibration", assistanceLevel: "independent", result: "partially_supported", scoringStatus: "valid", sourceLabel: "Criterion evaluation against server-held analytic criteria", revisionCount: 0, recordedAt: "2026-07-14T00:00:00.000Z" }],
      delayedReviewScheduled: false,
      explanation: "The server is still checking corroboration across fresh contexts."
    },
    learnerStatusClaim: null,
    retentionOutcome: null,
    updatedAt: "2026-07-14T00:00:00.000Z"
  };
}
