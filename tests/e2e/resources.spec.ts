import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import * as axeCore from "axe-core";
import type { PublicGroundedResource, PublicResourceCollection, PublicSyncSnapshot, ResourceCollectionResponse } from "@atlas/contracts";
import { createDatabase } from "../../apps/server/src/db.js";

const renderedResourceProjects = new Set(["chromium-768", "chromium-1366"]);

test("Explore stays optional, projection-neutral, and hidden throughout delayed pre-response retrieval", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  test.skip(!renderedResourceProjects.has(testInfo.project.name), "Cycle 16 resource rendering is inspected at the 768 px floor and the 1366x768 laptop viewport.");
  await page.emulateMedia({ reducedMotion: "reduce" });

  const { studyId } = await openInstruction(page);
  const beforeSearch = await recoverySnapshot(page, studyId);
  const requestReachedBrowser = deferred();
  const releaseRequest = deferred();
  let delayedResourcePost = false;

  await page.route(/\/api\/studies\/[^/]+\/resources$/, async (route) => {
    if (route.request().method() !== "POST" || delayedResourcePost) {
      await route.continue();
      return;
    }
    delayedResourcePost = true;
    requestReachedBrowser.resolve();
    await releaseRequest.promise;
    await route.continue();
  });

  const initialExplorer = await openResourceExplorer(page, "not_requested");
  await expect(initialExplorer).toContainText(/Resources, media, citations, and link activity never count as an answer, attempt, or demonstration of learning/i);
  const resourceResponsePromise = page.waitForResponse((response) => (
    response.request().method() === "POST"
    && new URL(response.url()).pathname === `/api/studies/${studyId}/resources`
  ));
  await initialExplorer.getByRole("button", { name: "Find grounded resources" }).click();
  await requestReachedBrowser.promise;

  await expect(initialExplorer).toHaveAttribute("aria-busy", "true");
  await expect(initialExplorer).toContainText("The optional resource operation is running. The active lesson remains usable.");
  await expect(page.getByRole("button", { name: "Continue to next waypoint" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Challenge me" })).toBeEnabled();

  releaseRequest.resolve();
  const resourceResponse = await resourceResponsePromise;
  if (!resourceResponse.ok()) throw new Error(`Resource request failed with ${resourceResponse.status()}: ${await resourceResponse.text()}`);
  const resourceResult = await resourceResponse.json() as ResourceCollectionResponse;
  expect(resourceResult.collection.status).toBe("complete");
  expect(resourceResult.collection.evidenceEligible).toBe(false);
  const groundedResources = collectionResources(resourceResult.collection);
  expect(groundedResources).toHaveLength(2);
  expect(groundedResources.every((resource) => resource.evidenceEligible === false)).toBe(true);
  expect(groundedResources.filter((resource) => resource.kind === "video")).toHaveLength(1);
  expect(groundedResources.find((resource) => resource.kind === "video")?.reviewedMedia).toBeNull();
  expect(JSON.stringify(resourceResult.collection)).not.toMatch(/reviewerIdentity|sourcePath|sha256Fingerprint|registryKey/);

  const completeExplorer = await openResourceExplorer(page, "complete");
  await expect(completeExplorer).toContainText("Search complete with 2 citation-grounded resources. The bounded collection contains fewer than three.");
  const alternatives = completeExplorer.locator("details").nth(1);
  await alternatives.locator(":scope > summary").click();
  const videoCard = completeExplorer.locator('article[data-resource-kind="video"]');
  await expect(videoCard).toContainText("Link only. Search-discovered or unreviewed video is never embedded.");
  await expect(completeExplorer.locator("iframe")).toHaveCount(0);

  await page.context().route("https://www.khanacademy.org/**", async (route) => {
    await route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Fixture external resource</title>" });
  });
  const popupPromise = page.waitForEvent("popup");
  await videoCard.getByRole("link", { name: /Open external resource/ }).click();
  const popup = await popupPromise;
  await popup.waitForLoadState("domcontentloaded");
  expect(new URL(popup.url()).hostname).toBe("www.khanacademy.org");
  await popup.close();

  const afterSearch = await recoverySnapshot(page, studyId);
  expect(afterSearch.recovery.evidenceCount).toBe(beforeSearch.recovery.evidenceCount);
  expect(afterSearch.instructionPlan?.currentStepId).toBe(beforeSearch.instructionPlan?.currentStepId);
  expect(afterSearch.resourceCollection).toMatchObject({ status: "complete", evidenceEligible: false });

  const expectedCitationIds = groundedResources.map((resource) => resource.citationId).sort();
  await selectProjection(page, "Outline");
  await assertResourceParity(page, expectedCitationIds);
  await selectProjection(page, "Flow");
  const flowExplorer = await assertResourceParity(page, expectedCitationIds);
  await expect(page.locator(".journey-landmark.active").locator('section[data-resource-status="complete"]')).toHaveCount(1);
  await expect(flowExplorer.locator("iframe")).toHaveCount(0);
  await selectProjection(page, "Classic");
  const classicExplorer = await assertResourceParity(page, expectedCitationIds);
  await openNestedAlternatives(classicExplorer);
  await expectNoHorizontalOverflow(page);
  await expectMinimumControlHeight(classicExplorer.getByRole("link", { name: /Open external resource/ }).first());
  await expectAxeClean(page);

  const routeHeading = page.getByRole("heading", { name: "mathematics relationship route" });
  await routeHeading.focus();
  await expect(routeHeading).toBeFocused();
  const screenshotPath = testInfo.outputPath(`resource-explorer-${testInfo.project.name}.png`);
  await page.screenshot({ path: screenshotPath, fullPage: true, animations: "disabled", caret: "hide" });
  await testInfo.attach(`resource-explorer-${testInfo.project.name}`, { path: screenshotPath, contentType: "image/png" });

  forceLatestResourceCollectionEmpty(studyId);
  await resumeLatestStudy(page);
  const zeroExplorer = await openResourceExplorer(page, "complete");
  await expect(zeroExplorer).toContainText("Search complete: zero resources were retained in the bounded citation-grounded collection.");
  await expect(zeroExplorer.locator("article")).toHaveCount(0);
  await expect(zeroExplorer.getByRole("link", { name: /Open external resource/ })).toHaveCount(0);

  await completeInstruction(page);
  await page.getByRole("button", { name: "Begin evidence checkpoint" }).click();
  await expect(page.getByRole("heading", { name: "Show what carries into a fresh context." })).toBeFocused();
  const activeAssessment = await recoverySnapshot(page, studyId);
  const activeObjectiveId = activeAssessment.assessment?.objectiveId;
  expect(activeObjectiveId).toBeTruthy();
  await assertResourcesWithheld(page);
  await expectDirectResourcesWithheld(page, studyId, activeObjectiveId!);
  await selectProjection(page, "Outline");
  await assertResourcesWithheld(page);
  await selectProjection(page, "Flow");
  await assertResourcesWithheld(page);
  await selectProjection(page, "Classic");

  const paused = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/lifecycle"));
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  expect((await paused).ok()).toBe(true);
  await expect(page.getByRole("heading", { name: "Checkpoint paused at a durable boundary." })).toBeVisible();
  await assertResourcesWithheld(page);
  await expectDirectResourcesWithheld(page, studyId, activeObjectiveId!);
  await selectProjection(page, "Outline");
  await assertResourcesWithheld(page);
  await selectProjection(page, "Flow");
  await assertResourcesWithheld(page);
  await selectProjection(page, "Classic");
  const resumed = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/lifecycle"));
  await page.getByRole("button", { name: "Resume checkpoint" }).click();
  expect((await resumed).ok()).toBe(true);
  await assertResourcesWithheld(page);
  await expectDirectResourcesWithheld(page, studyId, activeObjectiveId!);
  await page.getByLabel(/Subtract .* from both sides/).check();
  await submitSelectedCheckpoint(page);
  await submitCheckpoint(page, "Subtract the offset from both sides, then divide both sides by the coefficient because each reversible operation preserves equality.");
  await submitCheckpoint(page, "Substitute the proposed value into the original relationship and check that the left and right sides are equal.");
  await expect(page.getByRole("heading", { name: "Demonstrated now." })).toBeVisible();

  const completedRecovery = await recoverySnapshot(page, studyId);
  const objectiveId = completedRecovery.assessment?.objectiveId;
  expect(objectiveId).toBeTruthy();
  makeReviewDue(objectiveId!);
  await resumeDueReview(page);
  await expect(page.getByRole("region", { name: "Grounded resources" })).toHaveCount(1);
  await page.getByRole("button", { name: "Start fresh delayed review" }).click();

  await expect(page.getByText(/Uncued delayed retrieval/i)).toBeVisible();
  await assertResourcesWithheld(page);
  await expectDirectResourcesWithheld(page, studyId, objectiveId!);
  await selectProjection(page, "Outline");
  await assertResourcesWithheld(page);
  await selectProjection(page, "Flow");
  await assertResourcesWithheld(page);
  await selectProjection(page, "Classic");

  await page.getByRole("radio", { name: "Fairly confident" }).check();
  const confidenceSaved = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/confidence"));
  await page.getByRole("button", { name: "Record confidence and enable response" }).click();
  expect((await confidenceSaved).ok()).toBe(true);
  await expect(page.getByRole("button", { name: "Evaluate this response" })).toBeVisible();
  await assertResourcesWithheld(page);
  await expectDirectResourcesWithheld(page, studyId, objectiveId!);
  await selectProjection(page, "Outline");
  await assertResourcesWithheld(page);
  await selectProjection(page, "Flow");
  await assertResourcesWithheld(page);

  const preResponseRecovery = await recoverySnapshot(page, studyId);
  expect(preResponseRecovery.assessment?.delayedRetrievalStage).toBe("awaiting_response");
  expect(preResponseRecovery.resourceCollection).toBeNull();
  expect(preResponseRecovery.recovery.evidenceCount).toBe(completedRecovery.recovery.evidenceCount);
  await expectNoHorizontalOverflow(page);
});

test("reviewed external media is learner-started, accessible, and failure-safe", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  test.skip(!renderedResourceProjects.has(testInfo.project.name), "Cycle 16 reviewed-media rendering is audited at the 768 px floor and 1366x768 laptop viewport.");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { studyId } = await openInstruction(page);
  const recovery = await recoverySnapshot(page, studyId);
  const initialResponse = await page.request.get(`/api/studies/${studyId}/resources`);
  expect(initialResponse.ok()).toBe(true);
  const initial = await initialResponse.json() as PublicResourceCollection;
  expect(initial.status).toBe("not_requested");

  const videoId = "dQw4w9WgXcQ";
  const reviewedResult: ResourceCollectionResponse = {
    studyVersion: recovery.studyVersion,
    collection: {
      schemaVersion: "resource-collection.v1",
      collectionId: randomUUID(),
      resumeBinding: null,
      studyId,
      objectiveId: initial.objectiveId,
      status: "complete",
      unavailableReason: null,
      recommendation: {
        schemaVersion: "grounded-resource.v1",
        id: randomUUID(),
        objectiveId: initial.objectiveId,
        citationId: `cite_${"b".repeat(32)}`,
        kind: "video",
        title: "Injected reviewed-media accessibility fixture",
        url: `https://www.youtube.com/watch?v=${videoId}`,
        sourceLabel: "youtube.com",
        availability: "unknown",
        availabilityCheckedAt: null,
        recommendationBasis: "Test-only public DTO for the reviewed-media browser boundary.",
        reviewedMedia: {
          schemaVersion: "reviewed-media.v1",
          identity: { provider: "youtube", videoId },
          reviewStatus: "reviewed",
          reviewedAt: "2026-07-16T12:00:00.000Z",
          captionStatus: "verified_present",
          semanticAlternative: "A complete semantic alternative remains visible before, during, and after the optional player.",
          targetExplanationClassification: "contains_target_explanation",
          hookEligible: false,
          embedEligible: true,
          evidenceEligible: false
        },
        evidenceEligible: false
      },
      alternatives: [],
      updatedAt: "2026-07-16T12:00:00.000Z",
      evidenceEligible: false
    }
  };
  let reviewedFixtureActive = false;
  await page.route(/\/api\/studies\/[^/]+\/snapshot$/, async (route) => {
    const response = await route.fetch();
    if (!reviewedFixtureActive) {
      await route.fulfill({ response });
      return;
    }
    const snapshot = await response.json() as PublicSyncSnapshot;
    snapshot.recovery.resourceCollection = reviewedResult.collection;
    await route.fulfill({ response, json: snapshot });
  });
  await page.route(/\/api\/studies\/[^/]+\/resources$/, async (route) => {
    if (route.request().method() === "POST") {
      reviewedFixtureActive = true;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reviewedResult) });
      return;
    }
    if (route.request().method() === "GET" && reviewedFixtureActive) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reviewedResult.collection) });
      return;
    }
    await route.continue();
  });
  await page.route("https://www.youtube-nocookie.com/**", async (route) => {
    await route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Reviewed media fixture</title>" });
  });

  const initialExplorer = await openResourceExplorer(page, "not_requested");
  await initialExplorer.getByRole("button", { name: "Find grounded resources" }).click();
  const reviewedExplorer = await openResourceExplorer(page, "complete");
  await expect(reviewedExplorer.getByText("Content reviewed")).toBeVisible();
  await expect(reviewedExplorer).toContainText("Contains a target explanation.");
  await expect(reviewedExplorer.locator("iframe")).toHaveCount(0);
  await expectAxeClean(page);

  const load = reviewedExplorer.getByRole("button", { name: "Load reviewed video" });
  await load.click();
  const frame = reviewedExplorer.locator("iframe");
  await expect(frame).toHaveCount(1);
  await expect(frame).toHaveAttribute("src", `https://www.youtube-nocookie.com/embed/${videoId}`);
  await expect(frame).not.toHaveAttribute("src", /autoplay/u);
  await expectAxeClean(page);
  await reviewedExplorer.getByRole("button", { name: "Player unavailable" }).click();
  await expect(frame).toHaveCount(0);
  await expect(reviewedExplorer.getByRole("alert")).toContainText("text alternative and source link remain available");
  await expect(load).toBeFocused();
});

test("a failed optional resource route leaves instruction usable", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  test.skip(!renderedResourceProjects.has(testInfo.project.name), "Cycle 16 resource failure is checked at the 768 px floor and 1366x768 laptop viewport.");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openInstruction(page);
  await page.route(/\/api\/studies\/[^/]+\/resources$/, async (route) => {
    if (route.request().method() === "POST") {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ code: "provider_failed", message: "Optional resource fixture failed." })
      });
      return;
    }
    await route.continue();
  });

  const explorer = await openResourceExplorer(page, "not_requested");
  const failedResponse = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/resources"));
  await explorer.getByRole("button", { name: "Find grounded resources" }).click();
  expect((await failedResponse).status()).toBe(503);
  await expect(page.locator('section[data-resource-status="not_requested"]')).toHaveCount(1);
  const continueButton = page.getByRole("button", { name: "Continue to next waypoint" });
  await expect(continueButton).toBeEnabled();
  await expect(page.getByRole("button", { name: "Challenge me" })).toBeEnabled();
  await continueButton.click();
  await expect(page.getByRole("heading", { name: "Name the invariant" })).toBeVisible();
});

async function openInstruction(page: Page): Promise<{ studyId: string }> {
  await page.goto("/");
  await page.getByRole("button", { name: "Help me learn this" }).click();
  await page.getByLabel("Question text").fill("Solve 2x + 5 = 17 and explain why each operation is valid.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  const selected = page.waitForResponse((response) => response.request().method() === "PUT" && /\/studies\/[^/]+\/presentation$/.test(new URL(response.url()).pathname));
  await page.getByRole("button", { name: /Classic Study/ }).click();
  const selectedResponse = await selected;
  expect(selectedResponse.ok()).toBe(true);
  const studyId = new URL(selectedResponse.url()).pathname.split("/")[3];
  if (!studyId) throw new Error("Route selection did not expose the current study id.");
  await page.getByRole("button", { name: "Skip" }).click();
  await page.getByRole("button", { name: "Open the instructional route" }).click();
  await expect(page.getByRole("heading", { name: "Mark the destination" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Grounded resources" })).toHaveCount(1);
  return { studyId };
}

async function openResourceExplorer(page: Page, status: PublicResourceCollection["status"]): Promise<Locator> {
  const explorer = page.locator(`section[data-resource-status="${status}"]`);
  await expect(explorer).toHaveCount(1);
  const details = explorer.locator("details").first();
  if (!(await details.evaluate((element: HTMLDetailsElement) => element.open))) {
    await details.locator(":scope > summary").click();
  }
  await expect(details).toHaveAttribute("open", "");
  return explorer;
}

async function openNestedAlternatives(explorer: Locator): Promise<void> {
  const alternatives = explorer.locator("details").nth(1);
  if (await alternatives.count() === 0) return;
  if (!(await alternatives.evaluate((element: HTMLDetailsElement) => element.open))) {
    await alternatives.locator(":scope > summary").click();
  }
}

async function selectProjection(page: Page, projection: "Classic" | "Outline" | "Flow"): Promise<void> {
  const control = page.getByRole("button", { name: projection, exact: true });
  if (await control.getAttribute("aria-pressed") === "true") return;
  const selectedRoute = await page.locator("[data-presentation-route]").first().getAttribute("data-presentation-route");
  const targetRoute = projection === "Flow" ? "flow" : projection === "Classic" ? "classic" : null;
  const persisted = targetRoute && targetRoute !== selectedRoute
    ? page.waitForResponse((response) => response.request().method() === "PUT" && /\/studies\/[^/]+\/presentation$/.test(new URL(response.url()).pathname))
    : null;
  const projected = projection === "Flow"
    ? page.waitForResponse((response) => response.request().method() === "GET" && /\/studies\/[^/]+\/flow$/.test(new URL(response.url()).pathname))
    : null;
  await control.click();
  if (persisted) expect((await persisted).ok()).toBe(true);
  if (projected) {
    const projectionResponse = await projected;
    if (!projectionResponse.ok()) {
      throw new Error(`Flow projection failed with ${projectionResponse.status()}: ${await responseBodyOrTimeout(projectionResponse)}`);
    }
  }
  await expect(control).toHaveAttribute("aria-pressed", "true");
}

async function assertResourceParity(page: Page, expectedCitationIds: string[]): Promise<Locator> {
  const explorer = await openResourceExplorer(page, "complete");
  await expect(page.getByRole("region", { name: "Grounded resources" })).toHaveCount(1);
  const citationIds = (await explorer.locator("code").allTextContents()).sort();
  expect(citationIds).toEqual(expectedCitationIds);
  await expect(explorer).toContainText(/never count as an answer, attempt, or demonstration of learning/i);
  await expectNoHorizontalOverflow(page);
  return explorer;
}

async function completeInstruction(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Challenge me" }).click();
  for (const response of [
    "I get 4 and check it in the original relation because substitution preserves equality.",
    "The same reversible operation keeps both expressions equal because they represent one value.",
    "The move is valid because we subtract the same quantity from both sides.",
    "Subtract five from both sides, divide both sides by two, and check x equals six in the original equation."
  ]) {
    const input = page.locator("textarea[id^='response-']");
    await expect(input).toBeVisible();
    const inputId = await input.getAttribute("id");
    await input.fill(response);
    const responseCompleted = page.waitForResponse((candidate) => candidate.request().method() === "POST" && /\/instruction\/[^/]+\/steps\/[^/]+\/action$/.test(new URL(candidate.url()).pathname));
    await page.getByRole("button", { name: "Use this response" }).click();
    expect((await responseCompleted).ok()).toBe(true);
    if (inputId) await expect(page.locator(`[id="${inputId}"]`)).toHaveCount(0, { timeout: 15_000 });
  }
  await expect(page.getByRole("heading", { name: "Ready for an evidence checkpoint." })).toBeVisible();
}

async function submitSelectedCheckpoint(page: Page): Promise<void> {
  const responseCompleted = page.waitForResponse((candidate) => candidate.request().method() === "POST" && /\/assessments\/[^/]+\/items\/[^/]+\/respond$/.test(new URL(candidate.url()).pathname));
  await page.getByRole("button", { name: "Evaluate this response" }).click();
  const completed = await responseCompleted;
  expect(completed.ok()).toBe(true);
  await expect(page.locator(".status-pulse")).toHaveCount(0);
}

async function submitCheckpoint(page: Page, response: string): Promise<void> {
  const input = page.locator("textarea[id^='assessment-response-']");
  const inputId = await input.getAttribute("id");
  if (!inputId) throw new Error("The current checkpoint response did not expose a stable item id.");
  await input.fill(response);
  const responseCompleted = page.waitForResponse((candidate) => candidate.request().method() === "POST" && /\/assessments\/[^/]+\/items\/[^/]+\/respond$/.test(new URL(candidate.url()).pathname));
  await page.getByRole("button", { name: /Evaluate this response|Use this revision/ }).click();
  const completed = await responseCompleted;
  expect(completed.ok(), `Checkpoint response failed with ${completed.status()}: ${completed.ok() ? "" : await completed.text()}`).toBe(true);
  await expect.poll(async () => {
    const nextInput = page.locator("textarea[id^='assessment-response-']").first();
    return await nextInput.count() > 0 ? await nextInput.getAttribute("id") : null;
  }, { timeout: 15_000 }).not.toBe(inputId);
  await expect(page.locator(".status-pulse")).toHaveCount(0);
}

async function resumeLatestStudy(page: Page): Promise<void> {
  await page.reload();
  await page.locator(".study-history li").first().getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("region", { name: "Grounded resources" })).toHaveCount(1);
}

async function resumeDueReview(page: Page): Promise<void> {
  await page.reload();
  await page.locator(".study-history li").first().getByRole("button", { name: "Open due review" }).click();
  await expect(page.getByRole("button", { name: "Start fresh delayed review" })).toBeVisible();
}

async function assertResourcesWithheld(page: Page): Promise<void> {
  await expect(page.getByRole("region", { name: "Grounded resources" })).toHaveCount(0);
  await expect(page.locator("section[data-resource-status]")).toHaveCount(0);
  await expect(page.locator('iframe[src*="youtube-nocookie.com"]')).toHaveCount(0);
}

async function expectDirectResourcesWithheld(page: Page, studyId: string, objectiveId: string): Promise<void> {
  for (const url of [
    `/api/studies/${studyId}/resources`,
    `/api/studies/${studyId}/resources?objectiveId=${objectiveId}`
  ]) {
    const response = await page.request.get(url);
    expect(response.ok()).toBe(true);
    expect(await response.json()).toBeNull();
  }
}

async function recoverySnapshot(page: Page, studyId: string): Promise<RecoverySnapshot> {
  const response = await page.request.get(`/api/studies/${studyId}/recovery`);
  expect(response.ok()).toBe(true);
  return response.json() as Promise<RecoverySnapshot>;
}

function collectionResources(collection: PublicResourceCollection): PublicGroundedResource[] {
  return [collection.recommendation, ...collection.alternatives].filter((resource): resource is PublicGroundedResource => resource !== null);
}

function forceLatestResourceCollectionEmpty(studyId: string): void {
  const { sqlite } = createE2eDatabase();
  try {
    const exploration = sqlite.prepare("SELECT id FROM resource_explorations WHERE study_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1").get(studyId) as { id: string } | undefined;
    if (!exploration) throw new Error("No resource exploration was available for the zero-result fixture.");
    sqlite.transaction(() => {
      sqlite.prepare("DELETE FROM resources WHERE exploration_id = ?").run(exploration.id);
      sqlite.prepare("UPDATE resource_explorations SET status = 'complete', result_count = 0, is_complete = 1, unavailable_reason = NULL, public_message = 'No grounded results were found. This is a complete result.' WHERE id = ?").run(exploration.id);
    }).immediate();
  } finally {
    sqlite.close();
  }
}

function makeReviewDue(objectiveId: string): void {
  const { sqlite } = createE2eDatabase();
  try {
    sqlite.prepare("UPDATE retention_schedule SET due_at = '2000-01-01T00:00:00.000Z' WHERE objective_id = ? AND review_number = 1").run(objectiveId);
  } finally {
    sqlite.close();
  }
}

function createE2eDatabase(): ReturnType<typeof createDatabase> {
  const databaseFile = process.env.ATLAS_E2E_DATABASE_FILE;
  if (!databaseFile) throw new Error("ATLAS_E2E_DATABASE_FILE was not configured by Playwright.");
  return createDatabase(databaseFile);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
}

async function expectMinimumControlHeight(control: Locator): Promise<void> {
  const box = await control.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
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

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

async function responseBodyOrTimeout(response: { text: () => Promise<string> }): Promise<string> {
  return Promise.race([
    response.text(),
    new Promise<string>((resolve) => setTimeout(() => resolve("<response body did not complete within 2 seconds>"), 2_000))
  ]);
}

type RecoverySnapshot = {
  instructionPlan: { currentStepId: string | null } | null;
  assessment: { objectiveId: string | null; delayedRetrievalStage: string | null } | null;
  resourceCollection: PublicResourceCollection | null;
  recovery: { evidenceCount: number };
};
