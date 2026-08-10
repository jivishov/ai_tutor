import { expect, test, type Page } from "@playwright/test";
import * as axeCore from "axe-core";

test("text intake preserves corrections and routes one informative probe", async ({ page }) => {
  await openWorkspace(page);
  await page.getByLabel("Question text").fill("Solve 2x + 5 = 17 and explain why each operation is valid.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await expect(page.getByRole("heading", { name: "Check what the source says." })).toBeVisible();
  await expect(page.getByText("Proposed route · not a status claim")).toBeVisible();
  await page.getByLabel("Transcription").fill("Solve 2x + 5 = 17, explaining why each equivalent operation is valid.");
  await page.getByLabel("What do you want to be able to do?").fill("I want to justify equivalent operations in linear equations.");
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  await expect(page.getByRole("heading", { name: "Choose how you want to move through the lesson." })).toBeVisible();
  await expect(page.getByRole("button", { name: /Classic Study/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Flow Tutorial/ })).toBeVisible();
  const routeLayout = await page.evaluate(() => {
    const root = document.documentElement;
    const selection = document.querySelector(".route-selection")?.getBoundingClientRect();
    const footer = document.querySelector("footer")?.getBoundingClientRect();
    return {
      horizontalOverflow: root.scrollWidth > root.clientWidth + 1,
      selectionTop: selection?.top ?? -1,
      selectionBottom: selection?.bottom ?? Number.POSITIVE_INFINITY,
      footerBottom: footer?.bottom ?? Number.POSITIVE_INFINITY,
      viewportHeight: window.innerHeight
    };
  });
  expect(routeLayout.horizontalOverflow).toBe(false);
  expect(routeLayout.selectionTop).toBeGreaterThanOrEqual(0);
  expect(routeLayout.selectionBottom).toBeLessThanOrEqual(routeLayout.viewportHeight + 1);
  expect(routeLayout.footerBottom).toBeLessThanOrEqual(routeLayout.viewportHeight + 1);
  await chooseClassic(page);
  await expect(page.getByRole("heading", { name: "Quick question" })).toBeVisible();
  await page.getByLabel("Your answer").fill("I would begin with the equality relationship because applying the same operation to both sides preserves equivalent solutions.");
  await page.getByRole("button", { name: "Use answer" }).click();
  await expect(page.getByRole("heading", { name: "Begin with the confirmed target" })).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/answer key|complete solution|mastered/i);
  await expectAxeClean(page);
});

test("multiple questions require an explicit single choice", async ({ page }) => {
  await openWorkspace(page);
  await page.getByLabel("Question text").fill("[fixture:multiple] Question 1: determine acceleration. Question 2: explain net force and motion.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  const confirm = page.getByRole("button", { name: "Confirm and find a starting point" });
  await expect(confirm).toBeDisabled();
  await page.getByLabel(/Question B/).check();
  await expect(page.getByLabel("Selected question")).toHaveValue("Explain how the net force changes the object's motion.");
  await expect(confirm).toBeEnabled();
});

test("ambiguity clarification leads to a focused diagnostic", async ({ page }) => {
  await openWorkspace(page);
  await page.getByLabel("Question text").fill("[fixture:ambiguous] What is the rate?");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByLabel("Which course context matches this question?").selectOption({ label: "Physics / motion" });
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  await chooseClassic(page);
  await expect(page.getByRole("heading", { name: "Quick question" })).toBeVisible();
});

test("Skip lowers routing certainty without recording failure", async ({ page }) => {
  await openWorkspace(page);
  await page.getByLabel("Question text").fill("Explain how a physical relationship supports a quantitative conclusion.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  await chooseClassic(page);
  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page.getByRole("heading", { name: "Keep the starting point adjustable" })).toBeVisible();
  await expect(page.getByText(/No failure was recorded/i)).toBeVisible();
  await expect(page.getByText(/Routing certainty: low/i)).toBeVisible();
});

test("one screenshot can be cropped, replaced, removed, and analyzed", async ({ page }) => {
  await openWorkspace(page);
  await page.getByLabel("One screenshot").check();
  const image = { name: "cropped-question.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") };
  await page.getByRole("button", { name: /Choose or paste a screenshot/ }).focus();
  await page.evaluate(({ base64 }) => {
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const clipboard = new DataTransfer();
    clipboard.items.add(new File([bytes], "pasted-question.png", { type: "image/png" }));
    document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard }));
  }, { base64: image.buffer.toString("base64") });
  await expect(page.getByAltText("Selected question screenshot preview")).toBeVisible();
  await expect(page.getByText(/Pasted screenshot staged locally/i)).toBeVisible();
  await page.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByAltText("Selected question screenshot preview")).toHaveCount(0);
  await page.locator("#source-file").setInputFiles(image);
  await expect(page.getByAltText("Selected question screenshot preview")).toBeVisible();
  await page.getByText("Crop unrelated margins").click();
  await page.getByRole("slider", { name: "top" }).fill("10");
  await expect(page.getByRole("button", { name: "Replace" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove" })).toBeVisible();
  await page.getByRole("button", { name: "Analyze question" }).click();
  await expect(page.getByRole("heading", { name: "Check what the source says." })).toBeVisible();
});

test("the semantic Outline completes the fixture instructional spine", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  test.skip(testInfo.project.name !== "chromium-1024", "One complete deterministic journey is sufficient; width coverage is provided by the focused journeys.");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openWorkspace(page);
  await page.getByLabel("Question text").fill("Solve 2x + 5 = 17 and explain why each operation is valid.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  await chooseClassic(page);
  await page.getByRole("button", { name: "Skip" }).click();
  await page.getByRole("button", { name: "Open the instructional route" }).click();
  const instructionTitle = page.getByRole("heading", { name: "mathematics relationship route" });
  await expect(instructionTitle).toBeVisible();
  await expect(instructionTitle).toBeFocused();
  await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
  await expect(page.getByRole("button", { name: "Outline" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)).toBe(false);
  await page.evaluate(() => { document.documentElement.style.zoom = "1"; });

  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("heading", { name: "Study paused at a durable waypoint." })).toBeVisible();
  await page.getByRole("button", { name: "Resume study" }).click();
  await page.getByRole("button", { name: "Different example" }).click();
  await page.getByRole("button", { name: "Outline" }).click();
  await expect(page.getByRole("list", { name: "Complete instructional outline" }).getByRole("listitem")).toHaveCount(9);

  await page.getByRole("button", { name: "Continue to next waypoint" }).click();
  await expect(page.getByRole("math")).toBeVisible();
  await page.getByRole("button", { name: "Continue to next waypoint" }).click();
  await expect(page.getByRole("region", { name: "Different example version 1" })).toContainText(/Solve 7m/i);
  await page.getByRole("button", { name: "Continue to next waypoint" }).click();

  await page.getByRole("button", { name: "More support" }).click();
  await expect(page.locator(".outline-step.ready .support-note")).toContainText(/Neutral clarification/i);
  await page.getByRole("button", { name: "More support" }).click();
  await expect(page.locator(".outline-step.ready .support-note")).toContainText(/Strategy cue/i);
  await submitCurrent(page, "Subtract three from both sides because the same operation preserves equality.");
  await expect(page.getByText(/cannot serve as decisive independent evidence/i)).toBeVisible();
  await submitCurrent(page, "Add seven to both sides and divide by five because each operation preserves equality.");
  await submitCurrent(page, "q = 4, and I check it because 6 times 4 plus 1 equals 25.");
  await submitCurrent(page, "Both sides remain equal because the same reversible operation preserves the represented value.");
  await submitCurrent(page, "The move is valid because subtracting five from both sides preserves equality.");

  await expect(page.getByRole("button", { name: "Generate the complete source solution" })).toBeVisible();
  await expect(page.locator("main")).not.toContainText("x = 6");
  await page.getByRole("button", { name: "Generate the complete source solution" }).click();
  await page.getByRole("button", { name: "Generate, reveal, and mark exposure" }).click();
  await expect(page.getByText(/x = 6/)).toBeVisible();
  await submitCurrent(page, "Using the revealed reasoning, subtract five and divide by two to obtain x = 6.");
  await expect(page.getByRole("heading", { name: "Ready for an evidence checkpoint." })).toBeVisible();
  await expect(page.getByText(/no status claim exists until the server-owned evidence contract is satisfied/i)).toBeVisible();
  await expectAxeClean(page);
});

test("Flow selection and route switching preserve the active instructional position", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  test.skip(testInfo.project.name !== "chromium-1024", "Continuity is exercised once; route-choice layout runs in the shared viewport matrix.");
  await openWorkspace(page);
  await page.getByLabel("Question text").fill("Solve 2x + 5 = 17 and explain why each operation is valid.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  const flowSelection = page.waitForResponse((response) => response.request().method() === "PUT" && /\/studies\/[^/]+\/presentation$/.test(new URL(response.url()).pathname));
  const initialFlowProjection = page.waitForResponse((response) => response.request().method() === "GET" && /\/studies\/[^/]+\/flow$/.test(new URL(response.url()).pathname));
  await page.getByRole("button", { name: /Flow Tutorial/ }).click();
  const selectedResponse = await flowSelection;
  const projectedResponse = await initialFlowProjection;
  expect(selectedResponse.ok()).toBe(true);
  expect(projectedResponse.ok()).toBe(true);
  const projected = await projectedResponse.json() as { safePreview: Record<string, unknown> | null; nodes: Array<{ status: string; hook?: { media: { provenance: string; url: string | null }; evidenceEligible: boolean } | null }> };
  expect(projected.safePreview ? Object.keys(projected.safePreview).sort() : []).toEqual(["id", "learningFunction", "phase", "purpose", "title"]);
  expect(JSON.stringify(projected)).not.toContain("locked");
  expect(projected.nodes.find((node) => node.hook)?.hook).toMatchObject({ media: { provenance: "trusted_local", url: null }, evidenceEligible: false });
  const studyId = new URL(selectedResponse.url()).pathname.split("/")[3];
  expect(studyId).toBeTruthy();
  await expect(page.locator(".flow-journey")).toBeVisible();
  await expect(page.locator(".react-flow__node")).toHaveCount(3);
  await expect(page.locator(".journey-landmark.completed")).toBeVisible();
  await expect(page.locator(".journey-landmark.active")).toBeVisible();
  await expect(page.locator(".journey-landmark.preview")).toBeVisible();
  expect(await page.locator(".react-flow__edge-path").count()).toBeGreaterThanOrEqual(2);
  await expect(page.getByText("Trusted local Hook · non-explanatory · not evidence")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Focus active work" })).toHaveCount(0);
  await expectAxeClean(page);
  const transformBeforeZoom = await page.locator(".react-flow__viewport").getAttribute("style");
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(() => page.locator(".react-flow__viewport").getAttribute("style")).not.toBe(transformBeforeZoom);
  await page.getByRole("button", { name: "Skip" }).click();
  await page.getByRole("button", { name: "Open the instructional route" }).click();
  const currentHeading = page.getByRole("heading", { name: "Mark the destination" });
  await expect(currentHeading).toBeVisible();
  await expect(currentHeading).toBeFocused();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await expect(page.getByRole("button", { name: "Flow", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("heading", { name: "Study paused at a durable waypoint." })).toBeFocused();
  await page.getByRole("button", { name: "Resume study" }).click();
  await expect(currentHeading).toBeFocused();
  await page.getByRole("button", { name: "Outline" }).click();
  await expect(page.getByRole("button", { name: "Classic", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Continue to next waypoint" }).click();
  const nextHeading = page.getByRole("heading", { name: "Name the invariant" });
  await expect(nextHeading).toBeFocused();
  await page.getByRole("button", { name: "Flow", exact: true }).click();
  await expect(page.locator(".flow-journey")).toBeVisible();
  await expect(nextHeading).toBeFocused();
  const recoveryBeforeResponse = await page.request.get(`/api/studies/${studyId}/recovery`);
  expect(recoveryBeforeResponse.ok()).toBe(true);
  const recoveryBefore = await recoveryBeforeResponse.json() as RouteContinuityRecovery;

  const switchResponse = page.waitForResponse((response) => response.request().method() === "PUT" && /\/studies\/[^/]+\/presentation$/.test(new URL(response.url()).pathname));
  await page.getByRole("button", { name: "Classic", exact: true }).click();
  expect((await switchResponse).ok()).toBe(true);
  await expect(nextHeading).toBeVisible();
  await expect(page.getByRole("button", { name: "Classic", exact: true })).toHaveAttribute("aria-pressed", "true");
  const recoveryAfterResponse = await page.request.get(`/api/studies/${studyId}/recovery`);
  expect(recoveryAfterResponse.ok()).toBe(true);
  const recoveryAfter = await recoveryAfterResponse.json() as RouteContinuityRecovery;
  expect(recoveryAfter.studyVersion).toBe(recoveryBefore.studyVersion);
  expect(recoveryAfter.presentationRevision).toBe(recoveryBefore.presentationRevision + 1);
  expect(recoveryAfter.instructionPlan?.currentStepId).toBe(recoveryBefore.instructionPlan?.currentStepId);
  expect(recoveryAfter.instructionPlan?.steps).toEqual(recoveryBefore.instructionPlan?.steps);
  expect(recoveryAfter.objectives).toEqual(recoveryBefore.objectives);
  expect(recoveryAfter.assessment).toEqual(recoveryBefore.assessment);
  expect(recoveryAfter.recovery.attemptCount).toBe(recoveryBefore.recovery.attemptCount);
  expect(recoveryAfter.recovery.evidenceCount).toBe(recoveryBefore.recovery.evidenceCount);
  await page.getByRole("button", { name: "Continue to next waypoint" }).click();
  await expect(page.getByRole("heading", { name: "Study an analogous equation" })).toBeVisible();
});

test("contextual coaching persists with Classic, Outline, and derived Flow parity", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  test.skip(testInfo.project.name !== "chromium-1024", "One deterministic coaching journey covers route parity; viewport coverage runs across the shared Flow suite.");
  await openWorkspace(page);
  await page.getByLabel("Question text").fill("Solve 2x + 5 = 17 and explain why each operation is valid.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  await chooseClassic(page);
  await page.getByRole("button", { name: "Skip" }).click();
  await page.getByRole("button", { name: "Open the instructional route" }).click();

  await page.getByRole("button", { name: "Ask about this node" }).click();
  await page.getByLabel("Your focused question").fill("Why does this visible idea matter?");
  const coachResponse = page.waitForResponse((candidate) => candidate.request().method() === "POST" && /\/studies\/[^/]+\/coaching$/.test(new URL(candidate.url()).pathname));
  await page.getByRole("button", { name: "Ask about this node" }).click();
  expect((await coachResponse).ok()).toBe(true);
  const classicExchange = page.locator(".coach-exchange");
  await expect(classicExchange).toContainText("Why does this visible idea matter?");
  await expect(classicExchange).toContainText("non-evidentiary");

  const history = await (await page.request.get("/api/studies")).json() as Array<{ id: string }>;
  const studyId = history[0]!.id;
  const recovery = await (await page.request.get(`/api/studies/${studyId}/recovery`)).json() as { coachExchanges: Array<{ id: string; evidenceEligible: boolean; owner: { visibleNodeId: string } }> };
  expect(recovery.coachExchanges).toHaveLength(1);
  expect(recovery.coachExchanges[0]).toMatchObject({ evidenceEligible: false, owner: { visibleNodeId: expect.stringMatching(/^instruction:/) } });

  await page.getByRole("button", { name: "Outline" }).click();
  await expect(page.locator(".outline-step.ready .coach-exchange")).toContainText("Why does this visible idea matter?");
  const flowSelected = page.waitForResponse((response) => response.request().method() === "PUT" && /\/studies\/[^/]+\/presentation$/.test(new URL(response.url()).pathname));
  const flowProjected = page.waitForResponse((response) => response.request().method() === "GET" && /\/studies\/[^/]+\/flow$/.test(new URL(response.url()).pathname));
  await page.getByRole("button", { name: "Flow", exact: true }).click();
  expect((await flowSelected).ok()).toBe(true);
  expect((await flowProjected).ok()).toBe(true);
  const child = page.locator(".journey-landmark.coach");
  await expect(child).toBeVisible();
  await expect(child).toContainText("Why does this visible idea matter?");
  await expect(child).toContainText("not evidence");
  const childHost = page.locator(".react-flow__node:has(.journey-landmark.coach)");
  const coachNodeId = await child.getAttribute("data-flow-node-focus");
  expect(coachNodeId).toMatch(/^coach:/);
  let coachRectCommits = 0;
  page.on("request", (request) => {
    if (request.method() !== "PATCH" || !request.url().endsWith("/flow-layout")) return;
    try {
      const body = request.postDataJSON() as { operations?: Array<{ kind?: string; nodeId?: string }> };
      coachRectCommits += body.operations?.filter((operation) => operation.kind === "set_node_rect" && operation.nodeId === coachNodeId).length ?? 0;
    } catch {
      // The explicit assertion below reports an unexpected coach persistence attempt.
    }
  });
  const scrollBody = child.getByLabel("Scrollable waypoint content for Contextual field note");
  const scrollMetrics = await scrollBody.evaluate((element: HTMLElement) => ({ clientHeight: element.clientHeight, scrollHeight: element.scrollHeight }));
  expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight);
  await scrollBody.hover();
  await page.mouse.wheel(0, 260);
  await expect.poll(() => scrollBody.evaluate((element: HTMLElement) => element.scrollTop)).toBeGreaterThan(0);
  const beforeResize = await childHost.boundingBox();
  expect(beforeResize).not.toBeNull();
  await child.focus();
  const resizeHandle = childHost.locator(".flow-resize-handle.bottom.right");
  await expect(resizeHandle).toBeVisible();
  const resizeBounds = await resizeHandle.boundingBox();
  expect(resizeBounds).not.toBeNull();
  await page.mouse.move(resizeBounds!.x + resizeBounds!.width / 2, resizeBounds!.y + resizeBounds!.height / 2);
  await page.mouse.down();
  await page.mouse.move(resizeBounds!.x + resizeBounds!.width / 2 + 120, resizeBounds!.y + resizeBounds!.height / 2 + 100, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await childHost.boundingBox())?.width ?? 0).toBeGreaterThan(beforeResize!.width + 80);
  await expect.poll(async () => (await childHost.boundingBox())?.height ?? 0).toBeGreaterThan(beforeResize!.height + 60);
  const fitContent = child.getByRole("button", { name: "Fit" });
  await expect(fitContent).toBeVisible();
  await fitContent.click();
  await expect(child.getByText(/^Auto ·/)).toBeVisible();
  await expect(fitContent).toHaveCount(0);
  expect(coachRectCommits).toBe(0);
  const layout = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { preference: { nodeRects: Record<string, unknown>; focusedNodeId: string | null } };
  expect(Object.keys(layout.preference.nodeRects).some((key) => key.startsWith("coach:"))).toBe(false);
  expect(layout.preference.focusedNodeId?.startsWith("coach:") ?? false).toBe(false);
  expect(await page.locator("body").textContent()).not.toMatch(/private_context|provider_output|answer_key|solution_text|reasoning_canary/i);
  await page.screenshot({ path: testInfo.outputPath(`coaching-parity-${testInfo.project.name}.png`), animations: "disabled" });
});

test("Flow projection failure keeps retry and Classic recovery available", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-1024", "Projection failure recovery is exercised once.");
  await openWorkspace(page);
  await page.getByLabel("Question text").fill("Solve 2x + 5 = 17 and explain why each operation is valid.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  let projectionUnavailable = true;
  await page.route(/\/api\/studies\/[^/]+\/flow$/, async (route) => {
    if (projectionUnavailable) {
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "flow_unavailable", message: "Projection intentionally unavailable for recovery QA." }) });
      return;
    }
    await route.continue();
  });
  await page.getByRole("button", { name: /Flow Tutorial/ }).click();
  await expect(page.getByRole("alert")).toContainText("could not derive");
  await expect(page.getByRole("button", { name: "Retry journey" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Classic", exact: true })).toBeVisible();
  projectionUnavailable = false;
  const layoutRetried = page.waitForResponse((response) => response.request().method() === "GET" && response.url().endsWith("/flow-layout"));
  const projectionRetried = page.waitForResponse((response) => response.request().method() === "GET" && /\/studies\/[^/]+\/flow$/.test(new URL(response.url()).pathname));
  await page.getByRole("button", { name: "Retry journey" }).click();
  expect((await layoutRetried).ok()).toBe(true);
  expect((await projectionRetried).ok()).toBe(true);
  await expect(page.locator(".flow-journey")).toBeVisible();
  await expect.poll(() => activeFocusDescriptor(page)).toMatch(/^inside:/);
  await page.getByRole("button", { name: "Classic", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Quick question" })).toBeVisible();
});

test("presentation changes do not stale canonical Flow actions and reduced motion keeps active focus", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-1024", "Independent presentation revision and reduced-motion focus are exercised once.");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openWorkspace(page);
  await page.getByLabel("Question text").fill("Solve 2x + 5 = 17 and explain why each operation is valid.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  const flowSelection = page.waitForResponse((response) => response.request().method() === "PUT" && /\/studies\/[^/]+\/presentation$/.test(new URL(response.url()).pathname));
  await page.getByRole("button", { name: /Flow Tutorial/ }).click();
  const studyId = new URL((await flowSelection).url()).pathname.split("/")[3]!;
  await expect(page.locator('.flow-journey[data-reduced-motion="true"]')).toBeVisible();
  await page.getByRole("button", { name: "Skip" }).click();
  await page.getByRole("button", { name: "Open the instructional route" }).click();
  const activeHeading = page.getByRole("heading", { name: "Mark the destination" });
  await expect(activeHeading).toBeFocused();

  const sessionResponse = await page.request.get("/api/session");
  const recoveryResponse = await page.request.get(`/api/studies/${studyId}/recovery`);
  const session = await sessionResponse.json() as { csrfToken: string };
  const recovery = await recoveryResponse.json() as RouteContinuityRecovery;
  const externalVersion = await page.request.put(`/api/studies/${studyId}/presentation`, {
    headers: { "content-type": "application/json", "x-csrf-token": session.csrfToken },
    data: { commandId: crypto.randomUUID(), expectedPresentationRevision: recovery.presentationRevision, preference: recovery.presentationPreference }
  });
  expect(externalVersion.ok()).toBe(true);

  await page.getByRole("button", { name: "Continue to next waypoint" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Name the invariant" })).toBeVisible();
  await expect.poll(() => activeFocusDescriptor(page)).toMatch(/^inside:/);
  expect(await page.locator(".journey-landmark.active").evaluate((node) => getComputedStyle(node).transitionDuration)).toMatch(/0\.01ms|1e-05s|0s/);
});

type RouteContinuityRecovery = {
  studyVersion: number;
  presentationRevision: number;
  presentationPreference: Record<string, unknown>;
  instructionPlan: { currentStepId: string | null; steps: unknown[] } | null;
  objectives: unknown[];
  assessment: unknown;
  recovery: { attemptCount: number; evidenceCount: number };
};

async function openWorkspace(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "Help me learn this" }).click();
  const heading = page.getByRole("heading", { name: "What do you want help with?" });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();
  await expect(page.getByRole("group", { name: "Question source" })).toBeVisible();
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

async function chooseClassic(page: Page): Promise<void> {
  const persisted = page.waitForResponse((response) => response.request().method() === "PUT" && /\/studies\/[^/]+\/presentation$/.test(new URL(response.url()).pathname));
  await page.getByRole("button", { name: /Classic Study/ }).click();
  expect((await persisted).ok()).toBe(true);
}

async function submitCurrent(page: Page, response: string): Promise<void> {
  const currentStep = page.locator(".outline-step.ready");
  const input = currentStep.locator("textarea[id^='response-']");
  await expect(input).toBeVisible();
  await input.fill(response);
  const submit = currentStep.getByRole("button", { name: "Use this response" });
  await expect(submit).toBeEnabled();
  const action = page.waitForResponse((candidate) => candidate.request().method() === "POST" && /\/instruction\/[^/]+\/steps\/[^/]+\/action$/.test(new URL(candidate.url()).pathname));
  await submit.click();
  expect((await action).ok()).toBe(true);
  await expect(page.locator(".status-pulse")).toHaveCount(0);
}

async function activeFocusDescriptor(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.querySelector(".journey-landmark.active");
    const focused = document.activeElement as HTMLElement | null;
    const location = active && focused && active.contains(focused) ? "inside" : "outside";
    return `${location}:${focused?.tagName.toLowerCase() ?? "none"}#${focused?.id ?? ""}.${focused?.className ?? ""}`;
  });
}
