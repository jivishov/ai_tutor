import { expect, test, type Page } from "@playwright/test";
import * as axeCore from "axe-core";

test("validated simulation follows predict-measure-explain-transfer without becoming evidence", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  test.skip(!["chromium-768", "chromium-1366"].includes(testInfo.project.name), "Rendered simulation coverage is bounded to the viewport floor and canonical laptop width.");
  const studyId = await openPracticeTask(page);
  const before = await learningCounts(page, studyId);
  const generated = page.waitForResponse((response) => response.request().method() === "POST" && /\/instruction\/[^/]+\/steps\/[^/]+\/simulation$/.test(new URL(response.url()).pathname));
  await page.getByRole("button", { name: "Open optional interactive" }).click();
  expect((await generated).ok()).toBe(true);

  await expect(page.getByText(/Declarative.*deterministic.*not evidence/i)).toBeVisible();
  await page.locator("textarea[id^='simulation-prediction-']").fill("The output should increase by two units for each one-unit increase in the input.");
  await page.getByRole("button", { name: "Commit prediction" }).click();
  await page.getByRole("button", { name: "Record measurement" }).click();
  const slider = page.locator('input[type="range"]').first();
  const initialSliderValue = await slider.inputValue();
  await slider.focus();
  await slider.press("ArrowRight");
  expect(await slider.inputValue()).not.toBe(initialSliderValue);
  await page.getByRole("button", { name: "Record measurement" }).click();
  await expect(page.getByRole("button", { name: "Verify replay" })).toBeEnabled();
  await page.getByRole("button", { name: "Verify replay" }).click();
  await expect(page.getByRole("status")).toContainText(/byte-for-byte/i);
  await page.locator("textarea[id^='simulation-analysis-']").fill("The two rows show a constant increase in output for each fixed increase in input.");
  await page.getByRole("button", { name: "Continue to explanation" }).click();
  await page.locator("textarea[id^='simulation-explanation-']").fill("The declared linear rule preserves a constant rate of change over the bounded domain.");
  await page.getByRole("button", { name: "Continue to transfer" }).click();
  await page.locator("textarea[id^='simulation-transfer-']").fill("For a new input I would apply the same rate and intercept, then check the declared range.");
  await page.getByRole("button", { name: "Use this analysis in the parent response" }).click();

  const parentResponse = page.locator("textarea[id^='response-']");
  await expect(parentResponse).toContainText("Measurements:");
  await expect(parentResponse).not.toContainText("Trial 1: Input x 1.00 unitless, Output y 3.00 unitless\nTrial 2: Input x 1.00 unitless, Output y 3.00 unitless");
  await page.screenshot({ path: testInfo.outputPath(`simulation-detail-${testInfo.project.name}.png`), fullPage: true });
  await page.getByRole("button", { name: /Outline/ }).click();
  await expect(page.locator("textarea[id^='response-']")).toContainText("Measurements:");
  await page.getByRole("button", { name: /Flow/ }).click();
  await expect(page.locator("textarea[id^='response-']")).toContainText("Measurements:");
  await expect(page.getByRole("button", { name: "Use this response" })).toBeEnabled();
  await page.getByRole("button", { name: "Return to active" }).click();
  await expect(page.getByRole("heading", { name: "Map a linear relationship" })).toBeVisible();
  await expect(page.locator("textarea[id^='response-']")).toBeVisible();
  expect(await page.locator("main").evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await expectAxeClean(page);

  const after = await learningCounts(page, studyId);
  expect(after).toEqual(before);
  await page.waitForTimeout(300);
  await page.screenshot({ path: testInfo.outputPath(`simulation-flow-${testInfo.project.name}.png`), fullPage: true });
});

test("invalid or unavailable simulation data degrades to a semantic fallback without blocking the parent task", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-768", "Fallback and viewport-floor behavior are exercised once.");
  await page.route("**/api/studies/*/instruction/*/steps/*/simulation", async (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      schemaVersion: "simulation-fallback.v1",
      kind: "fallback",
      reason: "invalid_spec",
      title: "Interactive replaced with a semantic alternative",
      message: "The generated specification did not pass the local scientific boundary.",
      semanticAlternative: "Predict in writing, compare two bounded cases, explain the relationship, and apply it to the transfer prompt.",
      evidenceEligible: false
    })
  }));
  await openPracticeTask(page);
  await page.getByRole("button", { name: "Open optional interactive" }).click();
  await expect(page.getByRole("heading", { name: "Interactive replaced with a semantic alternative" })).toBeVisible();
  const parentResponse = page.locator("textarea[id^='response-']");
  await parentResponse.fill("I can continue with the bounded written comparison and justify the invariant relationship.");
  await expect(page.getByRole("button", { name: "Use this response" })).toBeEnabled();
});

async function openPracticeTask(page: Page): Promise<string> {
  const created = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/studies");
  await page.goto("/");
  await page.getByRole("button", { name: "Help me learn this" }).click();
  const body = await (await created).json() as { studyId: string };
  await page.getByLabel("Question text").fill("For y = 2x + 1, compare two cases and explain why the rate of change stays invariant.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  await page.getByRole("button", { name: /Classic Study/ }).click();
  await page.getByRole("button", { name: "Skip" }).click();
  await page.getByRole("button", { name: "Open the instructional route" }).click();
  await page.getByRole("button", { name: "Challenge me" }).click();
  await expect(page.locator("textarea[id^='response-']")).toBeVisible();
  return body.studyId;
}

async function learningCounts(page: Page, studyId: string): Promise<{ attempts: number; evidence: number }> {
  const response = await page.request.get(`/api/studies/${studyId}/recovery`);
  expect(response.ok()).toBe(true);
  const body = await response.json() as { recovery?: { attemptCount?: number; evidenceCount?: number }; attemptCount?: number; evidenceCount?: number };
  return {
    attempts: body.recovery?.attemptCount ?? body.attemptCount ?? 0,
    evidence: body.recovery?.evidenceCount ?? body.evidenceCount ?? 0
  };
}

async function expectAxeClean(page: Page): Promise<void> {
  const axeModule = axeCore as unknown as { source?: string; default?: { source?: string } };
  const axeSource = axeModule.source ?? axeModule.default?.source;
  if (!axeSource) throw new Error("axe-core source was not available");
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => (await (window as typeof window & { axe: typeof axeCore }).axe.run(document)).violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.map((node) => ({ target: node.target, html: node.html }))
    })));
  expect(violations).toEqual([]);
}
