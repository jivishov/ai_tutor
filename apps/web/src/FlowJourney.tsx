import { lazy, Suspense, type ReactNode } from "react";
import type { StudyView } from "./ViewControl.js";

const FlowJourneyCanvas = lazy(async () => {
  const module = await import("./FlowJourneyCanvas.js");
  return { default: module.FlowJourneyCanvas };
});

export type FlowJourneyProps = {
  studyId: string;
  studyVersion: number;
  reducedMotion: boolean;
  activePanel: ReactNode;
  activePanelEntityId: string;
  activeFooter?: ReactNode;
  focusTargetId: string;
  onViewChange: (view: StudyView) => void;
  viewDisabled?: boolean;
};

export function FlowJourney(props: FlowJourneyProps) {
  return (
    <Suspense fallback={<section className="flow-journey flow-shell-state" aria-label="Flow Tutorial spatial journey"><div className="flow-loading"><span className="status-pulse" aria-hidden="true" /><p aria-live="polite">Opening the spatial journey…</p></div></section>}>
      <FlowJourneyCanvas {...props} />
    </Suspense>
  );
}
