// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reviewedSimulationFixture } from "@atlas/interactive-runtime";
import type { PublicSimulationArtifact } from "@atlas/contracts";
import { SimulationActivity } from "./SimulationActivity.js";

afterEach(cleanup);

describe("SimulationActivity", () => {
  it("enforces prediction, records semantic measurements, verifies replay, and hands off only a parent-owned draft", () => {
    const onUseAnalysis = vi.fn();
    render(<SimulationActivity initialActivity={artifact()} studyId={randomUUID()} planId={randomUUID()} stepId="00000000-0000-4000-8000-000000000204" expectedStudyVersion={9} csrfToken="csrf" disabled={false} onUseAnalysis={onUseAnalysis} />);
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Not sure yet" }));
    const slider = screen.getByRole("slider", { name: /Input x/ });
    expect(slider).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Record measurement" }));
    fireEvent.change(slider, { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Record measurement" }));
    expect(screen.getByRole("table", { name: /Recorded practice measurements/ })).toHaveTextContent("2");
    fireEvent.click(screen.getByRole("button", { name: "Verify replay" }));
    expect(screen.getByRole("status")).toHaveTextContent(/byte-for-byte/i);
    fireEvent.change(screen.getByLabelText(/Describe the numerical pattern/), { target: { value: "The output increases by two for each one-unit increase." } });
    fireEvent.click(screen.getByRole("button", { name: "Continue to explanation" }));
    fireEvent.change(screen.getByLabelText(/Explain why the rate of change/), { target: { value: "The coefficient of x is two and the additive constant is one." } });
    fireEvent.click(screen.getByRole("button", { name: "Continue to transfer" }));
    fireEvent.change(screen.getByLabelText(/Predict y for an x value/), { target: { value: "At x equals six, y equals thirteen." } });
    fireEvent.click(screen.getByRole("button", { name: "Use this analysis in the parent response" }));
    expect(onUseAnalysis).toHaveBeenCalledTimes(1);
    expect(onUseAnalysis.mock.calls[0]?.[0]).toMatch(/Prediction: Not sure[\s\S]*Measurements:[\s\S]*Analysis:[\s\S]*Transfer:/);
  });

  it("renders a complete semantic fallback without a visual runtime", () => {
    render(<SimulationActivity initialActivity={{ schemaVersion: "simulation-fallback.v1", kind: "fallback", reason: "renderer_failure", title: "Visual unavailable", message: "The renderer failed safely.", semanticAlternative: "Use the table and written comparison.", evidenceEligible: false }} studyId={randomUUID()} planId={randomUUID()} stepId={randomUUID()} expectedStudyVersion={1} csrfToken="csrf" disabled={false} onUseAnalysis={() => undefined} />);
    expect(screen.getByRole("note")).toHaveTextContent("Use the table and written comparison.");
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  });
});

function artifact(): PublicSimulationArtifact {
  const objectiveId = randomUUID();
  return {
    schemaVersion: "simulation-artifact.v1",
    kind: "simulation",
    id: randomUUID(),
    studyId: randomUUID(),
    objectiveId,
    ownerStepId: "00000000-0000-4000-8000-000000000204",
    artifactVersion: 1,
    spec: reviewedSimulationFixture("mathematics", objectiveId, "Learner can interpret a linear relationship."),
    generatedAt: "2026-07-17T12:00:00.000Z",
    evidenceEligible: false,
    explicitSubmissionRequired: true
  };
}
