import { expect, test, type Page } from "@playwright/test";
import * as axeCore from "axe-core";
import { atlasOverview100NodeFixture } from "./fixtures/atlas-overview-100.js";

test("Atlas Overview is a full-page, navigable, isolated 100-node projection within browser budgets", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const studyId = await openClassicDiagnostic(page);
  const projection = atlasOverview100NodeFixture(studyId);
  let layout = defaultLayout();
  let patchCount = 0;
  let rectPatchCount = 0;
  await page.route(`**/api/studies/${studyId}/atlas-overview`, async (route) => route.fulfill({ json: projection }));
  await page.route(`**/api/studies/${studyId}/atlas-overview-layout`, async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: layout });
    patchCount += 1;
    const body = route.request().postDataJSON() as { operations: Array<Record<string, unknown>> };
    for (const operation of body.operations) {
      if (operation.kind === "reset_layout") layout = defaultLayout(layout.layoutRevision + 1);
      else if (operation.kind === "set_collapsed_regions") layout = { ...layout, layoutRevision: layout.layoutRevision + 1, preference: { ...layout.preference, collapsedRegionIds: operation.collapsedRegionIds as string[] } };
      else if (operation.kind === "set_focused_node") layout = { ...layout, layoutRevision: layout.layoutRevision + 1, preference: { ...layout.preference, focusedNodeId: operation.focusedNodeId as string } };
      else if (operation.kind === "set_node_rect") {
        rectPatchCount += 1;
        layout = { ...layout, layoutRevision: layout.layoutRevision + 1, preference: { ...layout.preference, nodeRects: { ...layout.preference.nodeRects, [operation.nodeId as string]: operation.rect as { x: number; y: number; width: number; height: number } } } };
      }
      else layout = { ...layout, layoutRevision: layout.layoutRevision + 1 };
    }
    return route.fulfill({ json: layout });
  });
  await page.getByLabel("Your answer").fill("My draft stays parent-owned while I inspect durable history.");
  await page.evaluate(() => {
    performance.mark("atlas-open-start");
    (window as unknown as { atlasLongTasks: Array<{ startTime: number; duration: number }> }).atlasLongTasks = [];
    new PerformanceObserver((list) => (window as unknown as { atlasLongTasks: Array<{ startTime: number; duration: number }> }).atlasLongTasks.push(...list.getEntries().map((entry) => ({ startTime: entry.startTime, duration: entry.duration })))).observe({ type: "longtask", buffered: true });
  });
  await page.getByRole("button", { name: "Atlas" }).click();
  await expect(page.locator("[data-atlas-overview-ready]")).toBeVisible();
  const stableRenderMs = await page.evaluate(() => performance.now() - performance.getEntriesByName("atlas-open-start").at(-1)!.startTime);
  expect(stableRenderMs).toBeLessThan(2_000);
  await expect(page.locator(".react-flow__node")).toHaveCount(3);
  await page.evaluate(() => performance.mark("atlas-expand-history-start"));

  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: /Expand Completed field history/ }).click();
  await expect(page.locator(".atlas-overview-density")).toContainText("9 additional visible");
  await expect(page.locator("[data-atlas-render-complete='true']")).toBeVisible();
  const historyLongestTask = await longestTaskSince(page, "atlas-expand-history-start");
  await expect(page.getByText("78 landmarks resting")).toBeVisible();
  await page.evaluate(() => performance.mark("atlas-browse-history-start"));
  await page.getByRole("button", { name: "Earlier landmarks" }).click();
  await expect(page.getByRole("button", { name: "Later landmarks" })).toBeVisible();
  await expect(page.locator("[data-atlas-render-complete='true']")).toBeVisible();
  const browseLongestTask = await longestTaskSince(page, "atlas-browse-history-start");
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: /Collapse Completed field history/ }).click();
  await expect(page.locator(".atlas-overview-density")).toContainText("0 additional visible");
  await page.evaluate(() => performance.mark("atlas-expand-explore-start"));
  await page.getByRole("button", { name: "More" }).click();
  await expect(page.getByText("100 durable landmarks")).toBeVisible();
  await page.getByRole("button", { name: /Expand Explore/ }).click();
  await expect(page.locator(".atlas-overview-density")).toContainText("8 additional visible");
  await expect(page.locator("[data-atlas-render-complete='true']")).toBeVisible();
  const exploreLongestTask = await longestTaskSince(page, "atlas-expand-explore-start");
  expect(historyLongestTask, "expanding the 89-node history region").toBeLessThanOrEqual(200);
  expect(browseLongestTask, "paging the bounded history window").toBeLessThanOrEqual(200);
  expect(exploreLongestTask, "expanding the 10-node explore region").toBeLessThanOrEqual(200);
  expect(patchCount).toBeGreaterThanOrEqual(2);

  const geometry = await page.evaluate(() => {
    const shell = document.querySelector<HTMLElement>(".atlas-overview-shell")!.getBoundingClientRect();
    const stage = document.querySelector<HTMLElement>(".atlas-overview-stage")!.getBoundingClientRect();
    const canvasMenu = document.querySelector<HTMLElement>(".atlas-canvas-menu")!.getBoundingClientRect();
    return { shellBottom: shell.bottom, stageTop: stage.top, stageBottom: stage.bottom, stageHeight: stage.height, canvasMenuHeight: canvasMenu.height, viewportHeight: innerHeight, pageOverflow: document.documentElement.scrollHeight > document.documentElement.clientHeight + 1 };
  });
  expect(geometry.shellBottom).toBeLessThanOrEqual(geometry.viewportHeight + 1);
  expect(geometry.stageTop).toBeLessThanOrEqual(57);
  expect(geometry.stageBottom).toBeLessThanOrEqual(geometry.viewportHeight + 1);
  expect(geometry.stageHeight).toBeGreaterThanOrEqual(geometry.viewportHeight - 58);
  expect(geometry.canvasMenuHeight).toBeLessThanOrEqual(64);
  expect(geometry.pageOverflow).toBe(false);

  const currentNode = page.locator(`[data-atlas-node-id="${projection.currentLandmarkId}"]`);
  await currentNode.focus();
  await currentNode.press("ArrowRight");
  await expect(page.locator("[data-atlas-node-id]:focus")).toHaveCount(1);
  await page.locator("[data-atlas-node-id]:focus").press("Home");
  await expect(currentNode).toBeFocused();
  if (testInfo.project.name === "chromium-1024") {
    const recoveryBeforeMove = await (await page.request.get(`/api/studies/${studyId}/recovery`)).json() as { studyVersion: number };
    const flowBeforeMove = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { layoutRevision: number };
    await expect(page.getByText("Drag a landmark by its Move row. Select it to resize.")).toBeVisible();
    await page.getByRole("button", { name: "Dismiss movement hint" }).click();
    await page.getByRole("button", { name: "Canvas Help" }).click();
    await expect(page.getByLabel("Atlas canvas help")).toContainText("Select it, then drag a handle or choose Taller");
    await page.getByRole("button", { name: "Close help" }).click();

    const currentHost = page.locator(`.react-flow__node:has([data-atlas-node-id="${projection.currentLandmarkId}"])`);
    const moveRow = currentHost.locator(".node-drag-surface");
    const moveRowBounds = await moveRow.boundingBox();
    expect(moveRowBounds).not.toBeNull();
    const beforePointerRectCount = rectPatchCount;
    await page.mouse.move(moveRowBounds!.x + moveRowBounds!.width / 2, moveRowBounds!.y + moveRowBounds!.height / 2);
    await page.mouse.down();
    await page.mouse.move(moveRowBounds!.x + moveRowBounds!.width / 2 + 72, moveRowBounds!.y + moveRowBounds!.height / 2 + 36, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => rectPatchCount, { message: "one Atlas pointer gesture should persist one moved rectangle" }).toBe(beforePointerRectCount + 1);
    const pointerRect = layout.preference.nodeRects[projection.currentLandmarkId];
    expect(pointerRect).toBeDefined();

    const protectedBody = currentHost.locator(".atlas-landmark-body");
    const protectedBounds = await protectedBody.boundingBox();
    expect(protectedBounds).not.toBeNull();
    await page.mouse.move(protectedBounds!.x + 12, protectedBounds!.y + 12);
    await page.mouse.down();
    await page.mouse.move(protectedBounds!.x + 84, protectedBounds!.y + 48, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(150);
    expect(rectPatchCount).toBe(beforePointerRectCount + 1);

    await currentNode.focus();
    await currentNode.press("Shift+Alt+ArrowDown");
    await expect.poll(() => rectPatchCount).toBe(beforePointerRectCount + 2);
    expect(layout.preference.nodeRects[projection.currentLandmarkId]?.y).toBe(pointerRect!.y + 80);
    await currentNode.press("ArrowLeft");
    await page.waitForTimeout(100);
    expect(rectPatchCount).toBe(beforePointerRectCount + 2);

    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "Undo layout change" }).click();
    await expect.poll(() => rectPatchCount).toBe(beforePointerRectCount + 3);
    expect(layout.preference.nodeRects[projection.currentLandmarkId]).toEqual(pointerRect);

    await currentNode.focus();
    const resizeHandle = currentHost.locator(".atlas-resize-handle.bottom.right");
    await expect(resizeHandle).toBeVisible();
    const resizeBounds = await resizeHandle.boundingBox();
    expect(resizeBounds).not.toBeNull();
    const beforeResizeRectCount = rectPatchCount;
    await page.mouse.move(resizeBounds!.x + resizeBounds!.width / 2, resizeBounds!.y + resizeBounds!.height / 2);
    await page.mouse.down();
    await page.mouse.move(resizeBounds!.x + resizeBounds!.width / 2 + 96, resizeBounds!.y + resizeBounds!.height / 2 + 64, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => rectPatchCount, { message: "one Atlas resize gesture should persist one resized rectangle" }).toBe(beforeResizeRectCount + 1);
    expect(layout.preference.nodeRects[projection.currentLandmarkId]?.width).toBeGreaterThan(pointerRect!.width);
    expect(layout.preference.nodeRects[projection.currentLandmarkId]?.height).toBeGreaterThan(pointerRect!.height);

    await page.getByRole("button", { name: "Fit current" }).click();
    await expect(currentNode).toBeVisible();
    const nodeCountBeforeDelete = await page.locator(".react-flow__node").count();
    await currentNode.focus();
    await currentNode.press("Delete");
    await expect(page.locator(".react-flow__node")).toHaveCount(nodeCountBeforeDelete);
    const sourceHandle = currentHost.locator(".react-flow__handle-right");
    await expect(sourceHandle).not.toHaveClass(/connectionindicator/);
    await expect(currentHost.locator(".react-flow__handle-left")).not.toHaveClass(/connectionindicator/);

    const recoveryAfterMove = await (await page.request.get(`/api/studies/${studyId}/recovery`)).json() as { studyVersion: number };
    const flowAfterMove = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { layoutRevision: number };
    expect(recoveryAfterMove.studyVersion).toBe(recoveryBeforeMove.studyVersion);
    expect(flowAfterMove.layoutRevision).toBe(flowBeforeMove.layoutRevision);

    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("group", { name: "Return to canonical study surface" }).getByRole("button", { name: "Classic" }).click();
    await page.getByRole("button", { name: "Atlas" }).click();
    await expect(page.locator("[data-atlas-overview-ready]")).toBeVisible();
    const restoredWorldPosition = await page.locator(`.react-flow__node:has([data-atlas-node-id="${projection.currentLandmarkId}"])`).evaluate((element: HTMLElement) => {
      const match = element.style.transform.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/);
      return match ? { x: Number(match[1]), y: Number(match[2]) } : null;
    });
    expect(restoredWorldPosition?.x).toBeCloseTo(pointerRect!.x, 3);
    expect(restoredWorldPosition?.y).toBeCloseTo(pointerRect!.y, 3);
  }
  await page.getByRole("button", { name: "Overview" }).click();
  await expect(page.locator(".react-flow__minimap")).toBeVisible();
  await page.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("group", { name: "Return to canonical study surface" }).getByRole("button", { name: "Classic" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Return to canonical study surface" }).getByRole("button", { name: "Outline" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Return to canonical study surface" }).getByRole("button", { name: "Flow" })).toBeVisible();
  const axeModule = axeCore as unknown as { source?: string; default?: { source?: string } };
  const axeSource = axeModule.source ?? axeModule.default?.source;
  if (!axeSource) throw new Error("axe-core source was not available");
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (root: Document, options: unknown) => Promise<{ violations: Array<{ id: string }> }> } }).axe;
    return (await axe.run(document, { rules: { "color-contrast": { enabled: false } } })).violations.map(({ id }) => id);
  });
  expect(violations).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath(`atlas-overview-${testInfo.project.name}.png`), animations: "disabled" });
  await page.getByRole("button", { name: "Current work" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("My draft stays parent-owned while I inspect durable history.");
});

test("Atlas Overview remains reachable at actual Chromium 200% page scale", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-768", "Actual 200% inspection runs once at the supported 768 px floor.");
  const studyId = await openClassicDiagnostic(page);
  await page.route(`**/api/studies/${studyId}/atlas-overview`, async (route) => route.fulfill({ json: atlasOverview100NodeFixture(studyId) }));
  await page.route(`**/api/studies/${studyId}/atlas-overview-layout`, async (route) => route.fulfill({ json: defaultLayout() }));
  await page.getByRole("button", { name: "Atlas" }).click();
  await expect(page.locator("[data-atlas-overview-ready]")).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await page.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("button", { name: "Current work" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Atlas Overview canvas controls" })).toBeVisible();
  expect(await page.evaluate(() => visualViewport?.scale ?? 1)).toBeGreaterThanOrEqual(2);
  await page.screenshot({ path: testInfo.outputPath("atlas-overview-actual-200-percent.png"), animations: "disabled" });
});

test("Atlas Overview withholds history and never requests saved layout during uncued retrieval", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  test.skip(testInfo.project.name !== "chromium-1024", "Retrieval redaction is rendered once; the server contract is covered independently.");
  const studyId = await openClassicDiagnostic(page);
  let layoutRequests = 0;
  const marker = "atlas:retrieval:current";
  await page.route(`**/api/studies/${studyId}/atlas-overview`, async (route) => route.fulfill({ json: {
    schemaVersion: "atlas-overview.v1",
    studyId,
    studyVersion: 9,
    canonicalEpisodePhase: "checking",
    retrieval: { state: "withheld_for_retrieval", explanation: "Atlas history returns after this uncued retrieval response is submitted." },
    regions: [{ id: "current-retrieval", title: "Current retrieval", purpose: "Prior context is withheld until the uncued response is submitted.", landmarkIds: [marker], collapsedByDefault: false }],
    landmarks: [{ id: marker, canonicalEntityId: null, kind: "retrieval", regionId: "current-retrieval", title: "Fresh retrieval in progress", summary: "The source, target, prior instruction, attempts, support, media, resources, interactives, and evidence trail are resting until this response is submitted.", status: "redacted", sequence: 0, occurredAt: null, interactionEvidenceEligible: false, actions: [{ kind: "return_to_current", regionId: null }] }],
    edges: [],
    currentLandmarkId: marker,
    actions: [{ kind: "return_to_current", regionId: null }]
  } }));
  await page.route(`**/api/studies/${studyId}/atlas-overview-layout`, async (route) => { layoutRequests += 1; await route.fulfill({ json: defaultLayout() }); });
  await page.getByRole("button", { name: "Atlas" }).click();
  await expect(page.getByRole("heading", { name: "Fresh retrieval in progress." })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Atlas history returns after this uncued retrieval response is submitted.")).toBeVisible();
  await expect(page.locator(".react-flow")).toHaveCount(0);
  expect(layoutRequests).toBe(0);
  expect(await page.locator("body").innerText()).not.toContain("How does y change with x?");
});

async function openClassicDiagnostic(page: Page): Promise<string> {
  await page.goto("/");
  await page.getByRole("button", { name: "Help me learn this" }).click();
  await page.getByLabel("Question text").fill("Solve 2x + 5 = 17 and explain why each operation is valid.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  const selected = page.waitForResponse((response) => response.request().method() === "PUT" && /\/studies\/[^/]+\/presentation$/.test(new URL(response.url()).pathname));
  await page.getByRole("button", { name: /Classic Study/ }).click();
  const response = await selected;
  const studyId = new URL(response.url()).pathname.split("/")[3];
  if (!studyId) throw new Error("Classic selection did not identify the study.");
  await expect(page.getByRole("heading", { name: "Quick question" })).toBeVisible();
  return studyId;
}

function defaultLayout(layoutRevision = 0) {
  return {
    layoutRevision,
    preference: {
      schemaVersion: "atlas-overview-layout.v1" as const,
      nodeRects: {},
      viewport: { x: 0, y: 0, zoom: 1 },
      collapsedRegionIds: ["history", "explore"],
      focusedNodeId: null as string | null
    }
  };
}

async function longestTaskSince(page: Page, markName: string): Promise<number> {
  return page.evaluate((name) => {
    const start = performance.getEntriesByName(name).at(-1)!.startTime;
    const tasks = (window as unknown as { atlasLongTasks: Array<{ startTime: number; duration: number }> }).atlasLongTasks;
    return Math.max(0, ...tasks.filter((task) => task.startTime >= start).map((task) => task.duration));
  }, markName);
}
