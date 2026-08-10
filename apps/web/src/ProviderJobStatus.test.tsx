// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderOperationKind, PublicProviderJob, PublicProviderJobStatus } from "@atlas/contracts";
import { ProviderJobStatus } from "./ProviderJobStatus.js";

const studyId = "10000000-0000-4000-8000-000000000001";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe("ProviderJobStatus", () => {
  it("rotates operation-specific running notes while exposing one stable accessible status", () => {
    vi.useFakeTimers();
    render(<ProviderJobStatus
      studyId={studyId}
      csrfToken="csrf"
      jobs={[job("20000000-0000-4000-8000-000000000002", "objective_proposal", "running")]}
      onChanged={vi.fn()}
    />);

    expect(screen.getByText("Running").classList.contains("sr-only")).toBe(true);
    expect(screen.getByText("Pinning your destination on the map").getAttribute("aria-hidden")).toBe("true");
    act(() => vi.advanceTimersByTime(3_600));
    expect(screen.getByText("Finding the clearest learning target")).toBeInstanceOf(HTMLElement);
    expect(screen.getAllByText("Running")).toHaveLength(1);
  });

  it("keeps one calm note when the learner prefers reduced motion", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: true }));
    render(<ProviderJobStatus
      studyId={studyId}
      csrfToken="csrf"
      jobs={[job("20000000-0000-4000-8000-000000000002", "diagnostic_probe", "running")]}
      onChanged={vi.fn()}
    />);

    act(() => vi.advanceTimersByTime(10_800));
    expect(screen.getByText("Choosing a quick knowledge check")).toBeInstanceOf(HTMLElement);
    expect(screen.queryByText("Looking for the best first clue")).toBeNull();
  });

  it("hides obsolete failures after the same operation later succeeds", () => {
    render(<ProviderJobStatus
      studyId={studyId}
      csrfToken="csrf"
      jobs={[
        job("20000000-0000-4000-8000-000000000002", "instruction_episode", "failed", "Obsolete failure"),
        job("30000000-0000-4000-8000-000000000003", "instruction_episode", "succeeded")
      ]}
      onChanged={vi.fn()}
    />);

    expect(screen.queryByRole("complementary", { name: "Provider operation status" })).toBeNull();
    expect(screen.queryByText("Obsolete failure")).toBeNull();
  });

  it("shows only the latest failure for repeated attempts of one operation", () => {
    render(<ProviderJobStatus
      studyId={studyId}
      csrfToken="csrf"
      jobs={[
        job("20000000-0000-4000-8000-000000000002", "instruction_episode", "failed", "Earlier failure"),
        job("30000000-0000-4000-8000-000000000003", "instruction_episode", "failed", "Latest failure")
      ]}
      onChanged={vi.fn()}
    />);

    expect(screen.getAllByText("Instruction episode")).toHaveLength(1);
    expect(screen.getAllByText("Failed")).toHaveLength(1);
    expect(screen.queryByText("Earlier failure")).toBeNull();
    expect(screen.getByText("Latest failure")).toBeInstanceOf(HTMLElement);
  });

  it("dismisses a failed strip while allowing a later failure to appear", () => {
    const firstFailure = job("20000000-0000-4000-8000-000000000002", "instruction_episode", "failed", "First failure");
    const firstRender = render(<ProviderJobStatus
      studyId={studyId}
      csrfToken="csrf"
      jobs={[firstFailure]}
      onChanged={vi.fn()}
    />);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss Instruction episode failure" }));
    expect(screen.queryByRole("complementary", { name: "Provider operation status" })).toBeNull();
    firstRender.unmount();

    const { rerender } = render(<ProviderJobStatus
      studyId={studyId}
      csrfToken="csrf"
      jobs={[firstFailure]}
      onChanged={vi.fn()}
    />);
    expect(screen.queryByRole("complementary", { name: "Provider operation status" })).toBeNull();

    rerender(<ProviderJobStatus
      studyId={studyId}
      csrfToken="csrf"
      jobs={[firstFailure, job("30000000-0000-4000-8000-000000000003", "instruction_episode", "failed", "Later failure")]}
      onChanged={vi.fn()}
    />);
    expect(screen.getByText("Later failure")).toBeInstanceOf(HTMLElement);
    expect(screen.getByRole("button", { name: "Dismiss Instruction episode failure" })).toBeInstanceOf(HTMLButtonElement);
  });
});

function job(id: string, operationKind: ProviderOperationKind, status: PublicProviderJobStatus, errorMessage?: string): PublicProviderJob {
  return {
    id,
    studyId,
    operationKind,
    status,
    predecessorJobId: null,
    possibleDuplicateCost: false,
    error: errorMessage ? { code: "provider_failed", message: errorMessage } : null,
    createdAt: "2026-07-18T13:00:00.000Z",
    updatedAt: "2026-07-18T13:00:00.000Z"
  };
}
