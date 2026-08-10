export type LifecycleDisposition = "purge" | "content_free_tombstone" | "minimal_remote_cleanup_debt";

export type DataLifecyclePolicyEntry = Readonly<{
  category: string;
  tables: readonly string[];
  disposition: LifecycleDisposition;
  notes: string;
}>;

export const dataLifecyclePolicy: readonly DataLifecyclePolicyEntry[] = Object.freeze([
  policy("study identity", ["studies"], "content_free_tombstone", "Keep only the opaque study id, lifecycle, version, and timestamps; clear learner goal, question, and cleanup internals."),
  policy("source and attachment metadata", ["source_revisions", "attachments", "provider_handles"], "purge", "Delete source text, transcriptions, crops, paths, hashes, and provider handles after debt capture."),
  policy("diagnostic", ["diagnostic_sessions", "diagnostic_probes"], "purge", "Delete diagnostic prompts, responses, routing detail, and private analysis."),
  policy("instruction", ["episodes", "instruction_plans", "instruction_steps", "instruction_task_secrets"], "purge", "Delete instruction, tasks, feedback, answer keys, rubrics, and source solutions."),
  policy("assessment and remediation", ["assessment_sessions", "assessment_items", "assessment_item_secrets", "assessment_item_pool", "assessment_feedback", "assessment_challenges", "remediation_plans", "prerequisite_detours"], "purge", "Delete public and private item, response, feedback, challenge, remediation, and detour content."),
  policy("attempts and evidence", ["attempts", "evidence_records", "blocking_evidence_records"], "purge", "Delete learner responses, scoring evidence, blocking observations, revisions, and evaluator provenance."),
  policy("retention", ["retention_schedule", "confidence_judgments"], "purge", "Delete review scheduling, non-evidentiary confidence artifacts, and completion state."),
  policy("resources", ["resources", "resource_explorations"], "purge", "Delete learner-linked resource requests, normalized topics, citation metadata, and recommendation bases."),
  policy("coaching and future artifacts", ["generated_artifacts", "coach_exchanges", "coach_exposure_ledger"], "purge", "Delete generated artifacts, public/private coaching exchanges, monotonic exposure provenance, and future media, resource, or interactive payloads."),
  policy("raw operations", ["outbox", "jobs", "provider_operations"], "purge", "Delete operation references, validated private inputs/outputs, immutable authorization facts, provider configuration snapshots, errors, and job state."),
  policy("events and idempotency", ["domain_events", "public_stream_events", "flow_layout_commands", "atlas_overview_layout_commands", "presentation_preference_commands"], "purge", "Delete private/public event payloads, sanitized stream events, and persisted command request/response bodies."),
  policy("presentation layouts", ["atlas_layout_preferences", "flow_layout_preferences", "atlas_overview_layout_preferences", "presentation_preferences"], "purge", "Delete learner layout, viewport, focus, and projection preferences."),
  policy("private files", ["private_data_files"], "purge", "Delete registered diagnostic, temporary, and generated files from server-private roots."),
  policy("remote cleanup debt", ["cleanup_debt"], "minimal_remote_cleanup_debt", "Retain only opaque provider identity/handle, credential fingerprint, retry metadata, and reason until resolved.")
]);

export const purgedStudyTableNames = Object.freeze(dataLifecyclePolicy
  .filter((entry) => entry.disposition === "purge")
  .flatMap((entry) => entry.tables));

function policy(category: string, tables: string[], disposition: LifecycleDisposition, notes: string): DataLifecyclePolicyEntry {
  return Object.freeze({ category, tables: Object.freeze(tables), disposition, notes });
}
