import type { InstructionRoute, ObjectiveContract } from "@atlas/contracts";

export function selectInstructionRoute(input: {
  objective: ObjectiveContract;
  diagnosticRoute: "transfer_challenge" | "target_instruction" | "prerequisite_check" | "uncertain";
}): { route: InstructionRoute; basis: string } {
  if (input.diagnosticRoute === "transfer_challenge") {
    return { route: "advanced_transfer", basis: "The independently scorable diagnostic route supports beginning with a fresh transfer task and adding explanation only for observed gaps." };
  }
  if (input.objective.knowledgeType === "conceptual_causal") {
    return { route: "conceptual_causal", basis: "The confirmed target asks for a causal explanation, so prediction, a causal model, contrasting cases, and application come before evaluation." };
  }
  if (input.objective.knowledgeType === "data_inquiry") {
    return { route: "data_inquiry", basis: "The confirmed target is an inquiry construct, so variables, controls, units, analysis, claim-evidence-reasoning, and limitations organize the route." };
  }
  if (input.objective.knowledgeType === "spatial_structural") {
    return { route: "spatial_structural", basis: "The confirmed target depends on spatial or structural relationships, so an annotated two-dimensional representation precedes any transformation." };
  }
  return { route: "quantitative_procedural", basis: "The confirmed target is quantitative or procedural, so an analogous worked example is followed by faded support, fresh independent practice, and transfer." };
}
