// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import * as axeCore from "axe-core";
import type {
  PublicGroundedResource,
  PublicProviderAuthorizationChallenge,
  PublicResourceCollection,
  PublicReviewedMedia
} from "@atlas/contracts";
import { ResourceExplorer, ReviewedMedia } from "./resource-explorer.js";

afterEach(cleanup);

describe("ResourceExplorer", () => {
  it("delegates requests while leaving the parent lesson interactive", async () => {
    const onRequest = vi.fn();
    const { container, rerender } = render(
      <>
        <button type="button">Continue lesson</button>
        <ResourceExplorer collection={collection("not_requested")} onRequest={onRequest} />
      </>
    );

    openExplorer();
    expect(screen.getByText(/resources, media, citations, and link activity never count/i)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Find grounded resources" }));

    expect(onRequest).toHaveBeenCalledWith({ kind: "request_resources" });
    expect(screen.getByRole("button", { name: "Continue lesson" })).toBeEnabled();

    rerender(
      <>
        <button type="button">Continue lesson</button>
        <ResourceExplorer collection={collection("searching")} onRequest={onRequest} />
      </>
    );
    expect(screen.getByText(/lesson remains available while this runs/i)).toBeVisible();
    expect(screen.getByRole("button", { name: "Continue lesson" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Find grounded resources" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Resume interrupted resource operation" }));
    expect(onRequest).toHaveBeenLastCalledWith({ kind: "request_resources" });

    rerender(
      <>
        <button type="button">Continue lesson</button>
        <ResourceExplorer collection={collection("synthesizing")} onRequest={onRequest} />
      </>
    );
    expect(screen.getByText(/checking citations and preparing/i)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Resume interrupted resource operation" }));
    expect(onRequest).toHaveBeenLastCalledWith({ kind: "request_resources" });
    expect((await axeCore.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });

  it("reports complete zero and fewer-than-three result states truthfully", () => {
    const onRequest = vi.fn();
    const { rerender } = render(<ResourceExplorer collection={collection("complete")} onRequest={onRequest} />);
    openExplorer();

    expect(screen.getByText(/search complete: zero resources were retained.*citation-grounded collection/i)).toBeVisible();
    expect(screen.queryByRole("article")).toBeNull();

    const recommendation = resource({
      id: "00000000-0000-4000-8000-000000000111",
      citationId: "cite_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      availability: "unknown"
    });
    const alternative = resource({
      id: "00000000-0000-4000-8000-000000000112",
      citationId: "cite_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      title: "A second grounded source",
      url: "https://resources.example.org/second"
    });
    rerender(
      <ResourceExplorer
        collection={collection("complete", { recommendation, alternatives: [alternative] })}
        onRequest={onRequest}
      />
    );

    expect(screen.getByText(/search complete with 2 citation-grounded resources.*bounded collection contains fewer than three/i)).toBeVisible();
    expect(screen.getByText("cite_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBeVisible();
    expect(screen.getByText("Availability unknown")).toBeVisible();
    const recommendationLink = screen.getAllByRole("link", { name: /open external resource/i })
      .find((link) => link.getAttribute("href") === "https://resources.example.org/lesson");
    expect(recommendationLink).toBeDefined();
    expect(recommendationLink).toHaveAttribute("href", "https://resources.example.org/lesson");
    expect(recommendationLink).toHaveAttribute("target", "_blank");
    expect(recommendationLink).toHaveAttribute("rel", expect.stringContaining("noopener"));

    fireEvent.click(screen.getByText(/1 grounded alternative/i));
    expect(screen.getByText("cite_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")).toBeVisible();
  });

  it("surfaces an exact resource Pro challenge through the same callback", () => {
    const onRequest = vi.fn();
    const challenge = proChallenge();
    const { rerender } = render(
      <ResourceExplorer
        collection={collection("awaiting_confirmation")}
        onRequest={onRequest}
      />
    );
    openExplorer();

    fireEvent.click(screen.getByRole("button", { name: "Review exact Pro confirmation" }));
    expect(onRequest).toHaveBeenLastCalledWith({ kind: "request_resources" });

    rerender(
      <ResourceExplorer
        collection={collection("awaiting_confirmation")}
        proChallenge={challenge}
        onRequest={onRequest}
      />
    );

    expect(screen.getByText(/gpt-5.4-pro/i)).toBeVisible();
    expect(screen.getByText("high")).toBeVisible();
    expect(document.body).not.toHaveTextContent(challenge.nonce);
    fireEvent.click(screen.getByRole("button", { name: "Confirm exact Pro job" }));

    expect(onRequest).toHaveBeenCalledWith({
      kind: "confirm_pro",
      proConfirmationNonce: challenge.nonce
    });

    rerender(
      <ResourceExplorer
        collection={collection("awaiting_confirmation")}
        proChallenge={challenge}
        pending
        onRequest={onRequest}
      />
    );
    expect(screen.getByRole("button", { name: "Running exact Pro job" })).toBeDisabled();
  });

  it.each([
    ["failed", /failed without changing the lesson or evidence state/i, "Try resource search again"],
    ["canceled", /lesson and evidence state are unchanged/i, "Try resource search again"],
    ["unknown_outcome", /approve a possible duplicate-cost retry/i, "Resume approved retry"],
    ["blocked_auth", /matching provider key/i, "Resume after restoring provider key"]
  ] as const)("keeps the %s state nonblocking and retryable", (status, message, actionName) => {
    const onRequest = vi.fn();
    render(<ResourceExplorer collection={collection(status)} onRequest={onRequest} />);
    openExplorer();
    expect(screen.getByText(message)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: actionName }));
    expect(onRequest).toHaveBeenCalledWith({ kind: "request_resources" });
  });

  it("renders search-discovered video as metadata and a link only", () => {
    const discoveredVideo = resource({
      id: "00000000-0000-4000-8000-000000000113",
      citationId: "cite_cccccccccccccccccccccccccccccccc",
      kind: "video",
      title: "Discovered video metadata",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      reviewedMedia: null
    });
    render(
      <ResourceExplorer
        collection={collection("complete", { recommendation: discoveredVideo })}
        onRequest={vi.fn()}
      />
    );
    openExplorer();

    expect(screen.getByText(/search-discovered or unreviewed video is never embedded/i)).toBeVisible();
    expect(screen.queryByRole("button", { name: /load reviewed video/i })).toBeNull();
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.getByRole("link", { name: /open external resource/i })).toHaveAttribute(
      "href",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );
  });

  it("does not render an external link for a non-public URL even if the typed boundary is bypassed", () => {
    const unsafe = resource({
      id: "00000000-0000-4000-8000-000000000114",
      citationId: "cite_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      url: "https://127.0.0.1/private"
    });
    render(
      <ResourceExplorer
        collection={collection("complete", { recommendation: unsafe })}
        onRequest={vi.fn()}
      />
    );
    openExplorer();

    expect(screen.getByText("External link unavailable.")).toBeVisible();
    expect(screen.queryByRole("link", { name: /open external resource/i })).toBeNull();
    expect(document.body.innerHTML).not.toContain("https://127.0.0.1/private");
  });
});

describe("ReviewedMedia", () => {
  it("waits for learner action, uses youtube-nocookie without autoplay, and always retains alternatives", async () => {
    const media = reviewedMedia();
    const { container } = render(
      <ReviewedMedia media={media} sourceUrl="https://www.youtube.com/watch?v=dQw4w9WgXcQ" title="Reviewed momentum clip" />
    );

    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.getByText(media.semanticAlternative)).toBeVisible();
    expect(screen.getByText(/contains a target explanation/i)).toBeVisible();
    expect(screen.getByText(/reviewed 2026-07-15/i)).toBeVisible();
    expect(screen.getByRole("link", { name: /open the source page/i })).toHaveAttribute(
      "href",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );

    fireEvent.click(screen.getByRole("button", { name: "Load reviewed video" }));
    const frame = screen.getByTitle("Reviewed video: Reviewed momentum clip");
    expect(frame).toHaveAttribute("src", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(frame.getAttribute("src")).not.toMatch(/autoplay/i);
    expect(frame.getAttribute("allow")).not.toMatch(/autoplay/i);
    expect(frame).toHaveAttribute("loading", "lazy");
    expect(screen.getByText(media.semanticAlternative)).toBeVisible();
    expect(screen.getByRole("link", { name: /open the source page/i })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Player unavailable" }));
    await waitFor(() => expect(screen.queryByTitle("Reviewed video: Reviewed momentum clip")).toBeNull());
    expect(screen.getByRole("alert")).toHaveTextContent(/player did not load/i);
    await waitFor(() => expect(screen.getByRole("button", { name: "Load reviewed video" })).toHaveFocus());

    fireEvent.click(screen.getByRole("button", { name: "Load reviewed video" }));
    fireEvent.click(screen.getByRole("button", { name: "Close video" }));
    expect(screen.queryByTitle("Reviewed video: Reviewed momentum clip")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Load reviewed video" })).toHaveFocus());
    expect((await axeCore.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });

  it("does not construct an iframe for a non-YouTube reviewed identity", () => {
    render(
      <ReviewedMedia
        media={{ ...reviewedMedia(), identity: { provider: "trusted_local", assetKey: "reviewed-balance-v1" }, embedEligible: false }}
        sourceUrl="https://resources.example.org/local-alternative"
        title="Reviewed local item"
      />
    );

    expect(screen.queryByRole("button", { name: /load reviewed video/i })).toBeNull();
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.getByText(/no approved external player/i)).toBeVisible();
    expect(screen.getByText(reviewedMedia().semanticAlternative)).toBeVisible();
  });

  it("requires explicit embed eligibility even for a reviewed YouTube identity", () => {
    render(
      <ReviewedMedia
        media={{ ...reviewedMedia(), embedEligible: false }}
        sourceUrl="https://www.youtube.com/watch?v=dQw4w9WgXcQ"
        title="Reviewed link-only clip"
      />
    );

    expect(screen.getByText(/contains a target explanation/i)).toBeVisible();
    expect(screen.queryByRole("button", { name: /load reviewed video/i })).toBeNull();
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.getByText(/no approved external player/i)).toBeVisible();
    expect(screen.getByRole("link", { name: /open the source page/i })).toBeVisible();
  });
});

function openExplorer(): void {
  const heading = screen.getByText("Grounded resources");
  const summary = heading.closest("summary");
  if (!(summary instanceof HTMLElement)) throw new Error("Resource Explorer summary was not rendered");
  fireEvent.click(summary);
}

function collection(
  status: PublicResourceCollection["status"],
  overrides: Partial<PublicResourceCollection> = {}
): PublicResourceCollection {
  return {
    schemaVersion: "resource-collection.v1",
    collectionId: status === "not_requested" ? null : "00000000-0000-4000-8000-000000000101",
    resumeBinding: ["awaiting_confirmation", "searching", "synthesizing", "blocked_auth", "unknown_outcome"].some((candidate) => candidate === status)
      ? { commandId: "00000000-0000-4000-8000-000000000104", expectedStudyVersion: 4 }
      : null,
    studyId: "00000000-0000-4000-8000-000000000102",
    objectiveId: "00000000-0000-4000-8000-000000000103",
    status,
    unavailableReason: status === "unavailable" ? "provider_unavailable" : null,
    recommendation: null,
    alternatives: [],
    updatedAt: "2026-07-16T12:00:00.000Z",
    evidenceEligible: false,
    ...overrides
  };
}

function resource(overrides: Partial<PublicGroundedResource> = {}): PublicGroundedResource {
  return {
    schemaVersion: "grounded-resource.v1",
    id: "00000000-0000-4000-8000-000000000110",
    objectiveId: "00000000-0000-4000-8000-000000000103",
    citationId: "cite_dddddddddddddddddddddddddddddddd",
    kind: "article",
    title: "A grounded lesson resource",
    url: "https://resources.example.org/lesson",
    sourceLabel: "Example learning library",
    availability: "available",
    availabilityCheckedAt: "2026-07-16T11:55:00.000Z",
    recommendationBasis: "Directly addresses the confirmed objective without using private learner text.",
    reviewedMedia: null,
    evidenceEligible: false,
    ...overrides
  };
}

function reviewedMedia(): PublicReviewedMedia {
  return {
    schemaVersion: "reviewed-media.v1",
    identity: { provider: "youtube", videoId: "dQw4w9WgXcQ" },
    reviewStatus: "reviewed",
    reviewedAt: "2026-07-15T18:00:00.000Z",
    captionStatus: "verified_present",
    semanticAlternative: "A cart receives a brief push, then continues moving while its speed is compared at equal time intervals.",
    targetExplanationClassification: "contains_target_explanation",
    hookEligible: false,
    embedEligible: true,
    evidenceEligible: false
  };
}

function proChallenge(): PublicProviderAuthorizationChallenge {
  return {
    jobId: "00000000-0000-4000-8000-000000000121",
    nonce: "00000000-0000-4000-8000-000000000122",
    expiresAt: "2026-07-16T12:10:00.000Z",
    operationKind: "resource_search",
    model: "gpt-5.4-pro",
    effort: "high",
    mode: "pro",
    catalogRevision: "catalog-2026-07-16",
    possibleDuplicateCost: false
  };
}
