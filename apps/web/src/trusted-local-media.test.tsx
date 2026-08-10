// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import * as axeCore from "axe-core";
import type { HookSpec } from "@atlas/contracts";
import { TrustedLocalMedia } from "./trusted-local-media.js";

const trustedLocalMediaKeys = [
  "flow-hook-quantitative_procedural-v1",
  "flow-hook-conceptual_causal-v1",
  "flow-hook-data_inquiry-v1",
  "flow-hook-spatial_structural-v1"
] as const;

afterEach(cleanup);

describe("trusted local media registry", () => {
  it.each(trustedLocalMediaKeys)("renders the allowlisted %s asset without an external source", async (localAssetKey) => {
    const { container } = render(
      <TrustedLocalMedia media={media(localAssetKey)} accessibilityEquivalent="A complete text equivalent." />
    );

    const image = screen.getByRole("img");
    expect(image.getAttribute("src")).toMatch(/^data:image\/svg\+xml,/);
    expect(image).toHaveAttribute("alt", expect.stringMatching(/\S/));
    expect(container.querySelector("figcaption")?.textContent).toMatch(/\S/);
    expect(container.querySelector("iframe, object, embed, video, audio, script")).toBeNull();
    expect(container.innerHTML).not.toMatch(/https?:\/\//i);
    expect(screen.getByRole("group", { name: "Illustration frames" })).toBeInstanceOf(HTMLElement);
    expect((await axeCore.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });

  it("moves through a sequence only through explicit controls", () => {
    render(
      <TrustedLocalMedia
        media={media("flow-hook-quantitative_procedural-v1")}
        accessibilityEquivalent="A complete text equivalent."
      />
    );

    const previous = screen.getByRole("button", { name: "Previous frame" });
    const next = screen.getByRole("button", { name: "Next frame" });
    expect(previous).toBeDisabled();
    expect(screen.getByText("Frame 1 of 2")).toBeVisible();
    expect(screen.getByRole("img", { name: /begin level/i })).toBeVisible();

    fireEvent.click(next);
    expect(next).toBeDisabled();
    expect(screen.getByText("Frame 2 of 2")).toBeVisible();
    expect(screen.getByRole("img", { name: /same amber change marker/i })).toBeVisible();

    fireEvent.click(previous);
    expect(screen.getByText("Frame 1 of 2")).toBeVisible();
  });

  it("uses a text equivalent for unknown, mismatched, or external media without exposing a URL", () => {
    const canaryUrl = "https://untrusted.example.invalid/do-not-fetch";
    const { rerender } = render(
      <TrustedLocalMedia media={media("unknown-local-key")} accessibilityEquivalent="Unknown asset text equivalent." />
    );
    expect(screen.getByRole("note")).toHaveTextContent("Unknown asset text equivalent.");
    expect(screen.queryByRole("img")).toBeNull();

    rerender(
      <TrustedLocalMedia
        media={{ ...media(null), provenance: "content_reviewed_external", kind: "reviewed_clip", url: canaryUrl, review: { ...review("unknown-local-key"), identity: { provider: "youtube", videoId: "dQw4w9WgXcQ" }, reviewedAt: "2026-07-14T12:00:00.000Z", embedEligible: true } }}
        accessibilityEquivalent="External media text equivalent."
      />
    );
    expect(screen.getByRole("note")).toHaveTextContent("External media text equivalent.");
    expect(document.body.innerHTML).not.toContain(canaryUrl);

    rerender(
      <TrustedLocalMedia
        media={{ ...media("flow-hook-data_inquiry-v1"), kind: "local_animation" }}
        accessibilityEquivalent="Mismatched media text equivalent."
      />
    );
    expect(screen.getByRole("note")).toHaveTextContent("Mismatched media text equivalent.");
  });

  it("contains a decode failure and retains the accessible description", () => {
    render(
      <TrustedLocalMedia
        media={media("flow-hook-spatial_structural-v1")}
        accessibilityEquivalent="The structure is described entirely in text."
      />
    );
    const image = screen.getByRole("img", { name: /front view/i });
    fireEvent.error(image);
    expect(screen.getByRole("img", { name: /front view/i })).toHaveTextContent("Illustration unavailable.");
    expect(screen.getByText("The structure is described entirely in text.")).toBeVisible();
    expect(screen.getByText("Front view: observe the labels and which parts touch.")).toBeVisible();
  });

  it("keeps reduced-motion media static while retaining manual access to every frame", () => {
    const { container } = render(
      <TrustedLocalMedia
        media={media("flow-hook-conceptual_causal-v1")}
        accessibilityEquivalent="A complete text equivalent."
        reducedMotion
      />
    );
    const region = container.querySelector("[data-motion='static']");
    expect(region).toBeInstanceOf(HTMLElement);
    expect(screen.getByText("Static frames are shown for reduced motion.")).toBeVisible();
    expect(container.querySelector("animate, animateTransform, video")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next frame" }));
    expect(screen.getByText("Frame 2 of 2")).toBeVisible();
  });

});

function media(localAssetKey: string | null): HookSpec["media"] {
  return {
    kind: "trusted_scenario",
    provenance: "trusted_local",
    localAssetKey,
    url: null,
    review: review(localAssetKey ?? "unknown-local-key"),
    containsTargetExplanation: false
  };
}

function review(assetKey: string) {
  return {
    schemaVersion: "reviewed-media.v1" as const,
    identity: { provider: "trusted_local" as const, assetKey },
    reviewStatus: "reviewed" as const,
    reviewedAt: "2026-07-15T01:52:24.000Z",
    captionStatus: "not_applicable" as const,
    semanticAlternative: "Complete text equivalent.",
    targetExplanationClassification: "non_explanatory" as const,
    hookEligible: true,
    embedEligible: false,
    evidenceEligible: false as const
  };
}
