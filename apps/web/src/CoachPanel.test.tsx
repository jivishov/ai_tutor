// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CoachExchange, CoachOwner } from "@atlas/contracts";
import { CoachPanel } from "./CoachPanel.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CoachPanel", () => {
  it("submits the exact owner/version command and collapses older non-evidentiary exchanges", async () => {
    const owner: CoachOwner = { visibleNodeId: "instruction:00000000-0000-4000-8000-000000000801", canonicalEntityId: "00000000-0000-4000-8000-000000000801", kind: "instruction_step", taskId: null, taskVersion: null };
    const initial = [exchange(1, owner), exchange(2, owner)];
    let body: Record<string, unknown> | null = null;
    const committed = vi.fn(async () => undefined);
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ studyVersion: 13, exchange: exchange(3, owner) }), { status: 200, headers: { "content-type": "application/json" } });
    }));

    render(<CoachPanel studyId="00000000-0000-4000-8000-000000000802" studyVersion={12} csrfToken="csrf" objectiveId="00000000-0000-4000-8000-000000000803" owner={owner} initialExchanges={initial} onCommitted={committed} />);
    expect(screen.getByText("1 earlier exchange")).toBeInstanceOf(HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Ask about this node" }));
    fireEvent.change(screen.getByLabelText("Your focused question"), { target: { value: "Why is this relation preserved?" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask about this node" }));

    expect(await screen.findByText(/Focused response 3/)).toBeInstanceOf(HTMLElement);
    expect(screen.getByText("2 earlier exchanges")).toBeInstanceOf(HTMLElement);
    expect(body).toMatchObject({ expectedStudyVersion: 12, objectiveId: "00000000-0000-4000-8000-000000000803", owner, learnerQuestion: "Why is this relation preserved?", proConfirmationNonce: null });
    expect(body).toHaveProperty("commandId");
    expect(Object.keys(body!).sort()).toEqual(["commandId", "expectedStudyVersion", "learnerQuestion", "objectiveId", "owner", "proConfirmationNonce"].sort());
    expect(committed).toHaveBeenCalledWith(13);
    expect(document.body.textContent).not.toMatch(/private_context|provider_output|rubric|answerKey/i);
  });

  it("does not offer a direct duplicate-cost retry for an unknown provider outcome", async () => {
    const owner: CoachOwner = { visibleNodeId: "instruction:00000000-0000-4000-8000-000000000801", canonicalEntityId: "00000000-0000-4000-8000-000000000801", kind: "instruction_step", taskId: null, taskVersion: null };
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (bodies.length === 1) return new Response(JSON.stringify({ code: "unknown_outcome", message: "Review the provider job first." }), { status: 409, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ studyVersion: 13, exchange: exchange(1, owner) }), { status: 200, headers: { "content-type": "application/json" } });
    }));

    render(<CoachPanel studyId="00000000-0000-4000-8000-000000000802" studyVersion={12} csrfToken="csrf" objectiveId="00000000-0000-4000-8000-000000000803" owner={owner} initialExchanges={[]} onCommitted={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Ask about this node" }));
    fireEvent.change(screen.getByLabelText("Your focused question"), { target: { value: "Why is this relation preserved?" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask about this node" }));
    expect(await screen.findByText(/provider outcome is unknown/i)).toBeInstanceOf(HTMLElement);
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Ask about this node" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]?.commandId).toBe(bodies[0]?.commandId);
  });
});

function exchange(exchangeVersion: number, owner: CoachOwner): CoachExchange {
  const suffix = (810 + exchangeVersion).toString().padStart(12, "0");
  return {
    schemaVersion: "coach-exchange.v1",
    id: `00000000-0000-4000-8000-${suffix}`,
    exchangeVersion,
    studyId: "00000000-0000-4000-8000-000000000802",
    objectiveId: "00000000-0000-4000-8000-000000000803",
    owner,
    sourceStudyVersion: 9 + exchangeVersion,
    providerJobId: `00000000-0000-4000-8000-${(820 + exchangeVersion).toString().padStart(12, "0")}`,
    learnerQuestion: `Question ${exchangeVersion}`,
    focusedAnswer: `Focused response ${exchangeVersion}`,
    assistanceLevel: "independent",
    exposure: { strategyExposed: false, workedStepExposed: false, solutionExposed: false },
    suggestedNextAction: "continue",
    evidenceEligible: false,
    createdAt: `2026-07-15T12:00:0${exchangeVersion}.000Z`
  };
}
