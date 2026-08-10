import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  catalogRevision,
  defaultModelConfiguration,
  listOperationCapabilities,
  openAIContractSnapshot,
  requiresExplicitConfirmation,
  supportsOperationConfiguration,
  supportsConfiguration,
  toPublicModelCatalog
} from "./index.js";

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("model catalog", () => {
  it("owns defaults, effort validation, and the Pro confirmation rule", () => {
    expect(supportsConfiguration(defaultModelConfiguration.model, "xhigh", "standard")).toBe(true);
    expect(requiresExplicitConfirmation(defaultModelConfiguration.model, "standard")).toBe(false);
    expect(requiresExplicitConfirmation(defaultModelConfiguration.model, "pro")).toBe(true);
  });

  it("returns a sanitized public contract", () => {
    const publicCatalog = toPublicModelCatalog();
    expect(publicCatalog.models).toHaveLength(3);
    expect(JSON.stringify(publicCatalog)).not.toContain("providerFamily");
  });

  it("centrally owns every registered operation capability and label", () => {
    expect(Object.keys(listOperationCapabilities())).toEqual(["intake_analysis", "objective_proposal", "diagnostic_probe", "instruction_episode", "guided_practice", "different_example", "source_solution", "assessment_item_generation", "criterion_evaluation", "remediation_generation", "contextual_coaching", "resource_search", "resource_synthesis", "simulation_spec_generation"]);
    for (const operation of Object.values(listOperationCapabilities())) {
      expect(operation.displayName).toBeTruthy();
      expect(operation.reasoningEffort).toBe("configured");
      expect(operation.proPolicy).toBe("model_confirmation_policy");
    }
    expect(listOperationCapabilities().resource_search.allowedTools).toEqual(["web_search"]);
    expect(listOperationCapabilities().resource_synthesis.allowedTools).toEqual([]);
    expect(listOperationCapabilities().simulation_spec_generation.allowedTools).toEqual([]);
    expect(listOperationCapabilities().instruction_episode).toMatchObject({ promptVersion: "instruction-episode.prompt.v3", schemaVersion: "instruction-episode.v2" });
    expect(listOperationCapabilities().instruction_episode.prompt).toContain("generationPolicy.requiredStepOrder");
    expect(catalogRevision).toBe("2026-07-21.1");
    expect(supportsOperationConfiguration("resource_search", defaultModelConfiguration.model)).toBe(true);
    expect(supportsOperationConfiguration("resource_search", "not-in-the-catalog")).toBe(false);
    expect(supportsOperationConfiguration("resource_synthesis", "not-in-the-catalog")).toBe(false);
    expect(openAIContractSnapshot.webSearch).toEqual({ toolType: "web_search", toolChoice: "required", sourceInclude: "web_search_call.action.sources" });
  });

  it("keeps model identifiers out of application source", () => {
    const offenders = sourceFiles(workspaceRoot)
      .filter((path) => !path.includes(`${join("packages", "model-catalog")}`))
      .filter((path) => readFileSync(path, "utf8").includes("gpt-5.6-"));
    expect(offenders.map((path) => relative(workspaceRoot, path))).toEqual([]);
  });
});

function sourceFiles(root: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(root)) {
    if (["node_modules", "dist", ".git", "docs", "logs"].includes(entry)) continue;
    const path = join(root, entry);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if ([".ts", ".tsx", ".js"].includes(extname(path))) files.push(path);
  }
  return files;
}
