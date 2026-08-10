import { useId, useState } from "react";
import type { HookSpec } from "@atlas/contracts";

type TrustedLocalMediaKey =
  | "flow-hook-quantitative_procedural-v1"
  | "flow-hook-conceptual_causal-v1"
  | "flow-hook-data_inquiry-v1"
  | "flow-hook-spatial_structural-v1";

type LocalFrame = {
  id: string;
  src: string;
  alt: string;
  caption: string;
};

type LocalMediaDefinition = {
  title: string;
  allowedKinds: ReadonlyArray<HookSpec["media"]["kind"]>;
  frames: readonly LocalFrame[];
};

const trustedLocalMediaRegistry: Record<TrustedLocalMediaKey, LocalMediaDefinition> = {
  "flow-hook-quantitative_procedural-v1": {
    title: "Matched changes on a balance",
    allowedKinds: ["trusted_scenario", "image_sequence"],
    frames: [
      frame(
        "balanced-start",
        "Two equal sides of a balance begin level, with one covered quantity on each side.",
        "Both sides begin level. The covered values are intentionally unavailable.",
        `<line x1="80" y1="145" x2="480" y2="145" stroke="#315d74" stroke-width="12" stroke-linecap="round"/><path d="M280 145 L235 250 H325 Z" fill="#315d74"/><rect x="105" y="82" width="112" height="56" rx="10" fill="#f2c46d" stroke="#252a28" stroke-width="4"/><rect x="343" y="82" width="112" height="56" rx="10" fill="#f2c46d" stroke="#252a28" stroke-width="4"/><text x="161" y="118" text-anchor="middle" font-size="25" fill="#252a28">?</text><text x="399" y="118" text-anchor="middle" font-size="25" fill="#252a28">?</text>`
      ),
      frame(
        "balanced-matched-change",
        "The same amber change marker is attached to both sides of the still-level balance; the result remains covered.",
        "A matching change is visible on both sides. Predict what must remain true before calculating.",
        `<line x1="80" y1="145" x2="480" y2="145" stroke="#315d74" stroke-width="12" stroke-linecap="round"/><path d="M280 145 L235 250 H325 Z" fill="#315d74"/><rect x="105" y="82" width="112" height="56" rx="10" fill="#e9e2d2" stroke="#252a28" stroke-width="4"/><rect x="343" y="82" width="112" height="56" rx="10" fill="#e9e2d2" stroke="#252a28" stroke-width="4"/><circle cx="90" cy="110" r="24" fill="#f2c46d" stroke="#252a28" stroke-width="4"/><circle cx="470" cy="110" r="24" fill="#f2c46d" stroke="#252a28" stroke-width="4"/><text x="90" y="118" text-anchor="middle" font-size="22" fill="#252a28">+</text><text x="470" y="118" text-anchor="middle" font-size="22" fill="#252a28">+</text><text x="161" y="118" text-anchor="middle" font-size="25" fill="#252a28">?</text><text x="399" y="118" text-anchor="middle" font-size="25" fill="#252a28">?</text>`
      )
    ]
  },
  "flow-hook-conceptual_causal-v1": {
    title: "Matched systems with one changed condition",
    allowedKinds: ["trusted_scenario", "image_sequence"],
    frames: [
      frame(
        "causal-matched-start",
        "Two outlined systems labeled A and B begin with identical condition markers and covered outcomes.",
        "The systems begin matched. Their outcomes are still withheld.",
        `<rect x="72" y="55" width="176" height="188" rx="24" fill="#e9e2d2" stroke="#315d74" stroke-width="5"/><rect x="312" y="55" width="176" height="188" rx="24" fill="#e9e2d2" stroke="#315d74" stroke-width="5"/><circle cx="160" cy="115" r="28" fill="#71916f"/><circle cx="400" cy="115" r="28" fill="#71916f"/><rect x="112" y="174" width="96" height="38" rx="8" fill="#fffaf0" stroke="#252a28" stroke-width="3"/><rect x="352" y="174" width="96" height="38" rx="8" fill="#fffaf0" stroke="#252a28" stroke-width="3"/><text x="160" y="201" text-anchor="middle" font-size="22" fill="#252a28">?</text><text x="400" y="201" text-anchor="middle" font-size="22" fill="#252a28">?</text><text x="160" y="38" text-anchor="middle" font-size="22" fill="#252a28">A</text><text x="400" y="38" text-anchor="middle" font-size="22" fill="#252a28">B</text>`
      ),
      frame(
        "causal-one-change",
        "System A keeps a moss condition marker while system B has an amber condition marker; both outcomes remain covered.",
        "Only one condition changes. Choose an outcome that would make the comparison informative.",
        `<rect x="72" y="55" width="176" height="188" rx="24" fill="#e9e2d2" stroke="#315d74" stroke-width="5"/><rect x="312" y="55" width="176" height="188" rx="24" fill="#e9e2d2" stroke="#315d74" stroke-width="5"/><circle cx="160" cy="115" r="28" fill="#71916f"/><circle cx="400" cy="115" r="28" fill="#f2c46d"/><rect x="112" y="174" width="96" height="38" rx="8" fill="#fffaf0" stroke="#252a28" stroke-width="3"/><rect x="352" y="174" width="96" height="38" rx="8" fill="#fffaf0" stroke="#252a28" stroke-width="3"/><text x="160" y="201" text-anchor="middle" font-size="22" fill="#252a28">?</text><text x="400" y="201" text-anchor="middle" font-size="22" fill="#252a28">?</text><text x="160" y="38" text-anchor="middle" font-size="22" fill="#252a28">A</text><text x="400" y="38" text-anchor="middle" font-size="22" fill="#252a28">B</text>`
      )
    ]
  },
  "flow-hook-data_inquiry-v1": {
    title: "Two matched observation tables",
    allowedKinds: ["trusted_scenario", "image_sequence"],
    frames: [
      frame(
        "data-trial-a",
        "Trial A table lists input values 1, 2, and 3 beside observations 3, 5, and 7, without a trend line.",
        "Trial A shows raw observations only; no conclusion is supplied.",
        tableGraphic("Trial A", ["1", "2", "3"], ["3", "5", "7"], "#71916f")
      ),
      frame(
        "data-trial-b",
        "Trial B table lists input values 1, 2, and 3 beside observations 4, 6, and 8, without a trend line.",
        "Trial B changes one named condition. Compare the observations before explaining them.",
        tableGraphic("Trial B", ["1", "2", "3"], ["4", "6", "8"], "#f2c46d")
      )
    ]
  },
  "flow-hook-spatial_structural-v1": {
    title: "One structure from two orientations",
    allowedKinds: ["trusted_scenario", "image_sequence"],
    frames: [
      frame(
        "spatial-front-view",
        "Front view of three connected labeled parts: A above B, with B directly joined to C on the right.",
        "Front view: observe the labels and which parts touch.",
        `<path d="M170 85 L170 190 L330 190" fill="none" stroke="#315d74" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/><circle cx="170" cy="75" r="42" fill="#f2c46d" stroke="#252a28" stroke-width="4"/><circle cx="170" cy="200" r="42" fill="#e9e2d2" stroke="#252a28" stroke-width="4"/><circle cx="350" cy="200" r="42" fill="#71916f" stroke="#252a28" stroke-width="4"/><text x="170" y="84" text-anchor="middle" font-size="25" fill="#252a28">A</text><text x="170" y="209" text-anchor="middle" font-size="25" fill="#252a28">B</text><text x="350" y="209" text-anchor="middle" font-size="25" fill="#fffaf0">C</text><text x="470" y="66" text-anchor="end" font-size="18" fill="#315d74">FRONT</text>`
      ),
      frame(
        "spatial-turned-view",
        "Turned view of the same three connected parts: A appears left of B and C appears below B; B still touches both.",
        "Turned view: apparent direction changes while the labeled connections remain visible.",
        `<path d="M170 135 L310 135 L310 230" fill="none" stroke="#315d74" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/><circle cx="150" cy="135" r="42" fill="#f2c46d" stroke="#252a28" stroke-width="4"/><circle cx="330" cy="135" r="42" fill="#e9e2d2" stroke="#252a28" stroke-width="4"/><circle cx="330" cy="240" r="42" fill="#71916f" stroke="#252a28" stroke-width="4"/><text x="150" y="144" text-anchor="middle" font-size="25" fill="#252a28">A</text><text x="330" y="144" text-anchor="middle" font-size="25" fill="#252a28">B</text><text x="330" y="249" text-anchor="middle" font-size="25" fill="#fffaf0">C</text><path d="M455 82 A58 58 0 0 1 405 34" fill="none" stroke="#315d74" stroke-width="5"/><path d="M404 34 L420 35 L411 49 Z" fill="#315d74"/>`
      )
    ]
  }
};

function isTrustedLocalMediaKey(value: string | null): value is TrustedLocalMediaKey {
  return value !== null && Object.prototype.hasOwnProperty.call(trustedLocalMediaRegistry, value);
}

export function TrustedLocalMedia({ media, accessibilityEquivalent, reducedMotion = false }: {
  media: HookSpec["media"];
  accessibilityEquivalent: string;
  reducedMotion?: boolean;
}) {
  const titleId = useId();
  const captionId = useId();
  const [position, setPosition] = useState<{ assetKey: string | null; index: number }>({ assetKey: media.localAssetKey, index: 0 });
  const [failedFrames, setFailedFrames] = useState<ReadonlySet<string>>(() => new Set());

  if (
    media.provenance !== "trusted_local"
    || media.url !== null
    || !isTrustedLocalMediaKey(media.localAssetKey)
  ) {
    return <MediaFallback accessibilityEquivalent={accessibilityEquivalent} />;
  }

  const definition = trustedLocalMediaRegistry[media.localAssetKey];
  if (!definition.allowedKinds.includes(media.kind)) {
    return <MediaFallback accessibilityEquivalent={accessibilityEquivalent} />;
  }

  const index = position.assetKey === media.localAssetKey
    ? Math.min(position.index, definition.frames.length - 1)
    : 0;
  const current = definition.frames[index];
  if (!current) return <MediaFallback accessibilityEquivalent={accessibilityEquivalent} />;
  const failureKey = `${media.localAssetKey}:${current.id}`;
  const decodeFailed = failedFrames.has(failureKey);
  const hasSequence = definition.frames.length > 1;

  const selectFrame = (nextIndex: number) => {
    setPosition({ assetKey: media.localAssetKey, index: nextIndex });
  };

  return (
    <section
      className="trusted-local-media nodrag nopan nowheel"
      aria-labelledby={titleId}
      data-local-asset-key={media.localAssetKey}
      data-motion={reducedMotion ? "static" : "manual"}
    >
      <h3 id={titleId}>{definition.title}</h3>
      <figure aria-describedby={captionId}>
        {decodeFailed ? (
          <div className="trusted-local-media-fallback" role="img" aria-label={current.alt}>
            <strong>Illustration unavailable.</strong>
            <p>{accessibilityEquivalent}</p>
          </div>
        ) : (
          <img
            src={current.src}
            alt={current.alt}
            width={560}
            height={300}
            draggable={false}
            onError={() => setFailedFrames((failed) => new Set(failed).add(failureKey))}
            style={{ display: "block", width: "100%", height: "auto" }}
          />
        )}
        <figcaption id={captionId} aria-live="polite">{current.caption}</figcaption>
      </figure>
      {hasSequence ? (
        <div className="trusted-local-media-controls nodrag nopan" role="group" aria-label="Illustration frames">
          <button type="button" className="text-button nodrag nopan" onClick={() => selectFrame(index - 1)} disabled={index === 0}>Previous frame</button>
          <span aria-live="polite">Frame {index + 1} of {definition.frames.length}</span>
          <button type="button" className="text-button nodrag nopan" onClick={() => selectFrame(index + 1)} disabled={index === definition.frames.length - 1}>Next frame</button>
        </div>
      ) : null}
      {reducedMotion ? <p className="trusted-local-media-motion-note">Static frames are shown for reduced motion.</p> : null}
    </section>
  );
}

function MediaFallback({ accessibilityEquivalent }: { accessibilityEquivalent: string }) {
  return (
    <section className="trusted-local-media-fallback nodrag nopan nowheel" role="note" data-media-fallback="true">
      <strong>Local illustration unavailable.</strong>
      <p>{accessibilityEquivalent}</p>
    </section>
  );
}

function frame(id: string, alt: string, caption: string, graphic: string): LocalFrame {
  return { id, alt, caption, src: localSvgDataUri(graphic) };
}

function localSvgDataUri(graphic: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="300" viewBox="0 0 560 300"><rect width="560" height="300" rx="18" fill="#fffaf0"/>${graphic}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function tableGraphic(title: string, inputs: readonly string[], observations: readonly string[], accent: string): string {
  const rows = inputs.map((input, index) => {
    const y = 118 + index * 48;
    return `<line x1="120" y1="${y + 17}" x2="440" y2="${y + 17}" stroke="#c8c1b2" stroke-width="2"/><text x="205" y="${y}" text-anchor="middle" font-size="21" fill="#252a28">${input}</text><text x="355" y="${y}" text-anchor="middle" font-size="21" fill="#252a28">${observations[index] ?? "?"}</text>`;
  }).join("");
  return `<rect x="120" y="44" width="320" height="220" rx="16" fill="#e9e2d2" stroke="#315d74" stroke-width="4"/><rect x="120" y="44" width="320" height="54" rx="16" fill="${accent}"/><text x="280" y="79" text-anchor="middle" font-size="23" fill="#252a28">${title}</text><text x="205" y="112" text-anchor="middle" font-size="17" fill="#315d74">INPUT</text><text x="355" y="112" text-anchor="middle" font-size="17" fill="#315d74">OBSERVATION</text><line x1="280" y1="98" x2="280" y2="264" stroke="#c8c1b2" stroke-width="2"/>${rows}`;
}
