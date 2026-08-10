import type { AtlasOverviewLandmarkKind } from "@atlas/contracts";

const glyphs: Record<AtlasOverviewLandmarkKind | "trailhead" | "elicitation" | "practice" | "checkpoint" | "reflection", string> = {
  source: "S",
  trailhead: "S",
  objective: "◎",
  instruction: "≡",
  elicitation: "?",
  practice: "↗",
  checkpoint: "◇",
  reflection: "↺",
  coaching: "?",
  resource: "R",
  media: "M",
  interactive: "△",
  evidence: "◇",
  review: "◷",
  retrieval: "◷"
};

export type SemanticLandmarkKind = keyof typeof glyphs;

export function SemanticLandmarkStatus({ kind, label }: {
  kind: SemanticLandmarkKind;
  label: string;
}) {
  return <span className="semantic-landmark-status"><span aria-hidden="true">{glyphs[kind]}</span><span>{label}</span></span>;
}
