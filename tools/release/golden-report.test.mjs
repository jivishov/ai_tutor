import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { goldenCases } from "../../tests/golden/corpus.mjs";
import { goldenCaseSchema, goldenReviewRecordSchema } from "../../tests/golden/schema.mjs";
import { workspaceRoot } from "./lib.mjs";

test("golden corpus is strict, unique, and balanced at fifteen cases per discipline", () => {
  const parsed = goldenCases.map((goldenCase) => goldenCaseSchema.parse(goldenCase));
  assert.equal(parsed.length, 60);
  assert.equal(new Set(parsed.map((goldenCase) => goldenCase.id)).size, 60);
  for (const discipline of ["mathematics", "physics", "chemistry", "biology"]) {
    assert.equal(parsed.filter((goldenCase) => goldenCase.discipline === discipline).length, 15);
  }
});

test("approval cannot be represented without a real reviewer identity and review evidence", () => {
  const result = goldenReviewRecordSchema.safeParse({
    schemaVersion: "golden-review.v1",
    caseId: "MATH-01",
    status: "approved",
    approvalBasis: "human_reviewer",
    reviewer: null,
    humanTargetObjective: "Learner can solve an equation.",
    targetJudgment: "match",
    criterionJudgments: [],
    scienceJudgments: [],
    expectedEvidenceStatus: "demonstrated_now",
    notes: "approved"
  });
  assert.equal(result.success, false);
});

test("approval cannot omit explicit target or scientific judgments", () => {
  const result = goldenReviewRecordSchema.safeParse({
    schemaVersion: "golden-review.v1",
    caseId: "MATH-01",
    status: "approved",
    approvalBasis: "human_reviewer",
    reviewer: {
      name: "Case Reviewer",
      role: "teacher",
      organization: null,
      reviewedAt: "2026-07-17T12:00:00.000Z"
    },
    humanTargetObjective: "Learner can solve and justify a linear equation using equivalent operations.",
    criterionJudgments: [{ criterionId: "math-01:criterion", judgment: "supported" }],
    expectedEvidenceStatus: "demonstrated_now",
    notes: "The target and criterion were reviewed in full."
  });
  assert.equal(result.success, false);
});

test("biology representation metadata is not mislabeled as chemistry and source kinds reflect actual media", () => {
  const biologyRepresentation = goldenCases.find((goldenCase) => goldenCase.id === "BIOL-05");
  assert.deepEqual(biologyRepresentation.coverageTags, ["representation_connection"]);
  assert.equal(biologyRepresentation.source.kind, "text");
  assert.equal(goldenCases.find((goldenCase) => goldenCase.id === "MATH-09").source.kind, "screenshot");
  assert.equal(goldenCases.find((goldenCase) => goldenCase.id === "CHEM-10").source.kind, "text");
});

test("golden report persists a single machine-readable aggregate", async () => {
  const source = await readFile(resolve(workspaceRoot, "tools/release/golden-report.mjs"), "utf8");
  assert.match(source, /writeJson\(resolve\(outputDirectory, "golden-report\.json"\), aggregateReport\)/);
  assert.match(source, /schemaVersion: "golden-report\.v1"/);
  assert.match(source, /const reviewed = parsedCases/);
  assert.match(source, /review\.targetJudgment === "match"/);
  assert.match(source, /adverseScientificCaseIds/);
  assert.match(source, /pendingCases/);
});
