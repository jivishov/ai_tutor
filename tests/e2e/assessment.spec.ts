import { expect, test, type Page } from "@playwright/test";
import * as axeCore from "axe-core";
import { createDatabase } from "../../apps/server/src/db.js";

test("the Outline completes a three-item immediate checkpoint without a false mastery claim", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  test.skip(testInfo.project.name !== "chromium-1024", "One complete deterministic checkpoint journey is sufficient; shared viewport coverage runs separately.");
  await openCompletedInstruction(page);
  await beginCheckpoint(page);
  await page.getByRole("button", { name: "Outline" }).click();
  await expect(page.getByRole("list", { name: "Sequential checkpoint outline" })).toBeVisible();
  await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
  await expect(page.getByRole("heading", { name: "Show what carries into a fresh context." })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  await page.evaluate(() => { document.documentElement.style.zoom = "1"; });
  await page.getByLabel(/Subtract .* from both sides/).check();
  await submitSelectedCheckpoint(page);
  await submitCheckpoint(page, "Subtract the offset from both sides, then divide both sides by the coefficient because each reversible operation preserves equality.");
  await expect(page.getByText(/2 valid items this round/i)).toBeVisible();
  await submitCheckpoint(page, "Substitute the proposed value into the original relationship and check that the left and right sides are equal.");
  await expect(page.getByRole("heading", { name: "Demonstrated now." })).toBeVisible();
  await expect(page.getByText(/fresh delayed check/i)).toBeVisible();
  await expect(page.getByText(/not (?:a )?permanent(?:-mastery| mastery)/i).first()).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/100%|mastery percentage|mastered forever|permanently mastered/i);
  await expectAxeClean(page);
});

test("the Outline reaches changed-representation remediation and preserves learner agency", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  test.skip(testInfo.project.name !== "chromium-1024", "The full remediation journey runs once; adversarial server suites cover all three bounded cycles.");
  await openCompletedInstruction(page);
  await beginCheckpoint(page);
  await page.getByRole("button", { name: "Outline" }).click();
  await page.getByLabel(/left side only/i).check();
  await submitSelectedCheckpoint(page);
  await failConstructedItem(page);
  await failConstructedItem(page);
  await expect(page.getByText(/Focused remediation .* cycle 1 of 3/i)).toBeVisible();
  await expect(page.locator(".representation-change")).toContainText("Changed from");
  await expect(page.getByText(/Fresh task · never the failed item/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.locator("textarea[id^='remediation-response-']").fill("Apply the operation to both sides, keep them equal, and check the result in the original relationship.");
  await page.getByRole("button", { name: "Use this changed representation" }).click();
  await expect(page.getByText(/0 valid items this round/i)).toBeVisible();
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("heading", { name: "Checkpoint paused at a durable boundary." })).toBeVisible();
  await page.getByRole("button", { name: "Resume checkpoint" }).click();
  await expect(page.getByRole("heading", { name: /error-analysis contrast|learner-authored transfer|paired solution paths/i })).toBeVisible();
  await expectAxeClean(page);
});

test("the checkpoint remains operable without horizontal overflow at every supported viewport", async ({ page }) => {
  test.setTimeout(90_000);
  await openCompletedInstruction(page);
  await beginCheckpoint(page);
  await page.getByRole("button", { name: "Outline" }).click();
  await expect(page.getByRole("list", { name: "Sequential checkpoint outline" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  await expect(page.getByRole("button", { name: "Evaluate this response" })).toBeVisible();
});

test("delayed review stays uncued until confidence, then enables response and fresh transfer", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  test.skip(testInfo.project.name !== "chromium-1024", "The delayed-review order is exercised once in a real browser.");
  await openCompletedInstruction(page);
  await beginCheckpoint(page);
  await page.getByLabel(/Subtract .* from both sides/).check();
  await submitSelectedCheckpoint(page);
  await submitCheckpoint(page, "Subtract the offset from both sides, then divide both sides by the coefficient because each reversible operation preserves equality.");
  await submitCheckpoint(page, "Substitute the proposed value into the original relationship and check that the left and right sides are equal.");
  await expect(page.getByRole("heading", { name: "Demonstrated now." })).toBeVisible();

  const { studyId, recovery } = await latestRecovery(page);
  const objectiveId = recovery.assessment?.objectiveId;
  expect(objectiveId).toBeTruthy();
  makeReviewDue(objectiveId!);
  await page.reload();
  await page.locator(".study-history li").first().getByRole("button", { name: "Open due review" }).click();
  await page.getByRole("button", { name: "Start fresh delayed review" }).click();

  await expect(page.getByText(/Uncued delayed retrieval/i)).toBeVisible();
  await expect(page.getByRole("group", { name: "Before answering, how confident are you?" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Evaluate this response" })).toHaveCount(0);
  await expect(page.getByLabel("Evidence ledger")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ask about this node" })).toBeDisabled();
  const preResponse = await (await page.request.get(`/api/studies/${studyId}/recovery`)).json() as RecoveryShape;
  expect(preResponse.sourceRevision).toBeNull();
  expect(preResponse.instructionPlan).toBeNull();
  expect(preResponse.objectives).toEqual([]);
  expect(preResponse.assessment).toMatchObject({ objectiveId: null, instructionPlanId: null, delayedRetrievalStage: "awaiting_confidence", confidenceJudgment: null });
  expect(await (await page.request.get(`/api/studies/${studyId}/coaching`)).json()).toEqual([]);
  const evidenceBeforeConfidence = preResponse.recovery.evidenceCount;

  await page.getByRole("radio", { name: "Fairly confident" }).check();
  const confidenceSaved = page.waitForResponse((candidate) => candidate.request().method() === "POST" && candidate.url().endsWith("/confidence"));
  await page.getByRole("button", { name: "Record confidence and enable response" }).click();
  expect((await confidenceSaved).ok()).toBe(true);
  await expect(page.getByRole("button", { name: "Evaluate this response" })).toBeVisible();
  const afterConfidence = await (await page.request.get(`/api/studies/${studyId}/recovery`)).json() as RecoveryShape;
  expect(afterConfidence.recovery.evidenceCount).toBe(evidenceBeforeConfidence);
  expect(afterConfidence.assessment).toMatchObject({
    delayedRetrievalStage: "awaiting_response",
    confidenceJudgment: { artifactVersion: 1, choice: "fairly_confident", evidenceEligible: false }
  });
  await expect(page.getByRole("button", { name: "Ask about this node" })).toBeDisabled();

  await submitCheckpoint(page, "Add the same offset to both sides because applying the same reversible operation to the full equality preserves equal expressions.");
  await expect(page.getByText(/Fresh transfer/i)).toBeVisible();
  await expect(page.getByLabel("Evidence ledger")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ask about this node" })).toBeEnabled();
});

test("a corroborated prerequisite detour teaches, assesses, and returns to the preserved target", async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  test.skip(testInfo.project.name !== "chromium-1024", "The prerequisite detour and return are exercised once in a real browser.");
  await openCompletedInstruction(page);
  await beginCheckpoint(page);
  await page.getByLabel(/left side only/i).check();
  await submitSelectedCheckpoint(page);
  await failConstructedItem(page);
  await failConstructedItem(page);
  await expect(page.getByText(/Focused remediation .* cycle 1 of 3/i)).toBeVisible();

  const before = await latestRecovery(page);
  const targetAssessmentId = before.recovery.assessment?.id;
  const targetObjectiveId = before.recovery.assessment?.objectiveId;
  expect(targetAssessmentId).toBeTruthy();
  expect(targetObjectiveId).toBeTruthy();
  const targetEvidenceBefore = evidenceCountForObjective(targetObjectiveId!);
  accelerateStoppedRemediation(targetAssessmentId!);

  await page.reload();
  await page.locator(".study-history li").first().getByRole("button", { name: "Resume" }).click();
  await expect(page.getByText(/Focused remediation .* cycle 3 of 3/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "Reset to a prerequisite" })).toBeVisible();
  await page.getByRole("button", { name: "Reset to a prerequisite" }).click();
  await expect(page.getByRole("heading", { name: "Return to a blocking prerequisite." })).toBeVisible();

  await page.reload();
  await page.locator(".study-history li").first().getByRole("button", { name: "Resume" }).click();
  await page.getByRole("button", { name: "Challenge me" }).click();
  for (const response of [
    "I get 4 and check it in the original relation because substitution preserves equality.",
    "The same reversible operation keeps both expressions equal because they represent one value.",
    "The move is valid because we subtract the same quantity from both sides.",
    "Subtract five from both sides, divide both sides by two, and check x equals six in the original equation."
  ]) {
    await submitInstructionResponse(page, response);
  }
  await page.getByRole("button", { name: "Begin evidence checkpoint" }).click();
  for (const response of [
    "Substitute the value into the original relationship and verify that the left and right sides are equal because that checks every transformation.",
    "Add the same offset to both sides because applying the same reversible operation preserves equality.",
    "Create a fresh equation, solve it with reversible operations on both sides, and check the result by substitution in the original equation."
  ]) await submitCheckpoint(page, response);

  const after = await latestRecovery(page);
  expect(after.recovery.assessment).toMatchObject({ id: targetAssessmentId, objectiveId: targetObjectiveId, status: "active" });
  expect(evidenceCountForObjective(targetObjectiveId!)).toBe(targetEvidenceBefore);
  expect(detourStatus(targetAssessmentId!)).toBe("returned");
  await expect(page.getByText(/valid items this round/i)).toBeVisible();
});

async function openCompletedInstruction(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "Help me learn this" }).click();
  await page.getByLabel("Question text").fill("Solve 2x + 5 = 17 and explain why each operation is valid.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  await page.getByRole("button", { name: /Classic Study/ }).click();
  await page.getByRole("button", { name: "Skip" }).click();
  await page.getByRole("button", { name: "Open the instructional route" }).click();
  await page.getByRole("button", { name: "Challenge me" }).click();
  for (const response of [
    "I get 4 and check it in the original relation because substitution preserves equality.",
    "The same reversible operation keeps both expressions equal because they represent one value.",
    "The move is valid because we subtract the same quantity from both sides.",
    "Subtract five from both sides, divide both sides by two, and check x equals six in the original equation."
  ]) {
    await submitInstructionResponse(page, response);
  }
  await expect(page.getByRole("heading", { name: "Ready for an evidence checkpoint." })).toBeVisible();
}

async function submitInstructionResponse(page: Page, response: string): Promise<void> {
  const input = page.locator("textarea[id^='response-']");
  const inputId = await input.getAttribute("id");
  if (!inputId) throw new Error("The current instruction response did not expose a stable step id.");
  await input.fill(response);
  const responseCompleted = page.waitForResponse((candidate) => candidate.request().method() === "POST" && /\/instruction\/[^/]+\/steps\/[^/]+\/action$/.test(new URL(candidate.url()).pathname));
  await page.getByRole("button", { name: "Use this response" }).click();
  const completed = await responseCompleted;
  expect(completed.ok(), `Instruction response failed with ${completed.status()}: ${completed.ok() ? "" : await completed.text()}`).toBe(true);
  await expect(page.locator(`[id="${inputId}"]`)).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator(".status-pulse")).toHaveCount(0);
}

async function submitCheckpoint(page: Page, response: string): Promise<void> {
  const input = page.locator("textarea[id^='assessment-response-']");
  const inputId = await input.getAttribute("id");
  if (!inputId) throw new Error("The current checkpoint response did not expose a stable item id.");
  const submit = page.getByRole("button", { name: /Evaluate this response|Use this revision/ });
  const wasRevision = await page.getByRole("button", { name: "Use this revision" }).count() > 0;
  await input.fill(response);
  const responseCompleted = page.waitForResponse((candidate) => candidate.request().method() === "POST" && /\/assessments\/[^/]+\/items\/[^/]+\/respond$/.test(new URL(candidate.url()).pathname));
  await submit.click();
  const completed = await responseCompleted;
  expect(completed.ok(), `Checkpoint response failed with ${completed.status()}: ${completed.ok() ? "" : await completed.text()}`).toBe(true);
  if (wasRevision) {
    await expect(page.locator(`[id="${inputId}"]`)).toHaveCount(0, { timeout: 15_000 });
  } else {
    await expect.poll(async () => {
      const nextInputs = page.locator("textarea[id^='assessment-response-']");
      const nextInputId = await nextInputs.count() > 0 ? await nextInputs.first().getAttribute("id") : null;
      if (nextInputId !== inputId) return "advanced";
      return await page.getByRole("button", { name: "Use this revision" }).count() > 0 ? "revision" : "unchanged";
    }, { timeout: 15_000 }).not.toBe("unchanged");
  }
  await expect(page.locator(".status-pulse")).toHaveCount(0);
}

async function submitSelectedCheckpoint(page: Page): Promise<void> {
  const responseCompleted = page.waitForResponse((candidate) => candidate.request().method() === "POST" && /\/assessments\/[^/]+\/items\/[^/]+\/respond$/.test(new URL(candidate.url()).pathname));
  await page.getByRole("button", { name: "Evaluate this response" }).click();
  const completed = await responseCompleted;
  expect(completed.ok()).toBe(true);
  await expect(page.locator(".status-pulse")).toHaveCount(0);
}

async function beginCheckpoint(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Begin evidence checkpoint" }).click();
  await expect(page.getByRole("heading", { name: "Show what carries into a fresh context." })).toBeFocused();
}

async function failConstructedItem(page: Page): Promise<void> {
  await submitCheckpoint(page, "This response is long enough to inspect but deliberately omits every governing term and useful relationship.");
  await expect(page.getByRole("button", { name: "Use this revision" })).toBeVisible();
  await submitCheckpoint(page, "This revision remains unrelated to the required relationship and does not resolve the fresh task.");
}

async function expectAxeClean(page: Page): Promise<void> {
  const axeModule = axeCore as unknown as { source?: string; default?: { source?: string } };
  const axeSource = axeModule.source ?? axeModule.default?.source;
  if (!axeSource) throw new Error("axe-core source was not available");
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: () => Promise<{ violations: Array<{ id: string; nodes: Array<{ target: string[]; failureSummary?: string }> }> }> } }).axe;
    return (await axe.run()).violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })) }));
  });
  expect(violations).toEqual([]);
}

type RecoveryShape = {
  sourceRevision: unknown;
  instructionPlan: unknown;
  objectives: unknown[];
  assessment: { id: string; status: string; objectiveId: string | null; instructionPlanId: string | null; delayedRetrievalStage: string | null; confidenceJudgment: unknown } | null;
  recovery: { evidenceCount: number };
};

async function latestRecovery(page: Page): Promise<{ studyId: string; recovery: RecoveryShape }> {
  const history = await (await page.request.get("/api/studies")).json() as Array<{ id: string }>;
  const studyId = history[0]?.id;
  if (!studyId) throw new Error("No current study was available.");
  const recovery = await (await page.request.get(`/api/studies/${studyId}/recovery`)).json() as RecoveryShape;
  return { studyId, recovery };
}

function makeReviewDue(objectiveId: string): void {
  const { sqlite } = createE2eDatabase();
  try {
    sqlite.prepare("UPDATE retention_schedule SET due_at = '2000-01-01T00:00:00.000Z' WHERE objective_id = ? AND review_number = 1").run(objectiveId);
  } finally {
    sqlite.close();
  }
}

function accelerateStoppedRemediation(assessmentId: string): void {
  const { sqlite } = createE2eDatabase();
  try {
    sqlite.transaction(() => {
      sqlite.prepare("UPDATE assessment_sessions SET remediation_cycle_count = 3 WHERE id = ?").run(assessmentId);
      sqlite.prepare("UPDATE remediation_plans SET cycle_number = 3, status = 'stopped', feedback = 'Three focused remediation cycles have not yet resolved the required evidence.' WHERE session_id = ?").run(assessmentId);
    }).immediate();
  } finally {
    sqlite.close();
  }
}

function evidenceCountForObjective(objectiveId: string): number {
  const { sqlite } = createE2eDatabase();
  try {
    return Number((sqlite.prepare("SELECT count(*) AS count FROM evidence_records WHERE objective_id = ?").get(objectiveId) as { count: number }).count);
  } finally {
    sqlite.close();
  }
}

function detourStatus(targetAssessmentId: string): string | null {
  const { sqlite } = createE2eDatabase();
  try {
    return (sqlite.prepare("SELECT status FROM prerequisite_detours WHERE target_assessment_id = ?").get(targetAssessmentId) as { status: string } | undefined)?.status ?? null;
  } finally {
    sqlite.close();
  }
}

function createE2eDatabase(): ReturnType<typeof createDatabase> {
  const databaseFile = process.env.ATLAS_E2E_DATABASE_FILE;
  if (!databaseFile) throw new Error("ATLAS_E2E_DATABASE_FILE was not configured by Playwright.");
  return createDatabase(databaseFile);
}
