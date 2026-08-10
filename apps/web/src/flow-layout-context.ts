import { createContext, useContext } from "react";
import type { FlowLayoutEnvelope, FlowLayoutOperation } from "@atlas/contracts";

export type FlowLayoutManager = {
  envelope: FlowLayoutEnvelope | null;
  saveState: "idle" | "loading" | "pending" | "saved" | "error";
  error: string | null;
  commit: (operations: FlowLayoutOperation[]) => void;
  reload: () => Promise<void>;
};

export const FlowLayoutContext = createContext<FlowLayoutManager | null>(null);

export function useFlowLayoutManager(): FlowLayoutManager {
  const manager = useContext(FlowLayoutContext);
  if (!manager) throw new Error("Flow layout controls require a FlowLayoutProvider.");
  return manager;
}
