import { expect, test, type Locator, type Page, type Response as PlaywrightResponse } from "@playwright/test";

test("Flow is a full-page spatial workspace at every supported viewport", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await openFlowDiagnostic(page);
  const flow = page.locator(".flow-journey");
  const active = page.locator(".journey-landmark.active");
  await expect(flow).toBeVisible();
  await expect(active).toBeVisible();
  await expect(page.locator(".flow-active-dock, .flow-stage")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Focus active work" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Return to active" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Overview" })).toBeVisible();
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0);
  const orientation = page.getByLabel("Journey orientation");
  for (const label of ["Confirmed target", "Current phase", "Completed", "Active node", "Purpose-only preview", "Why this next?"]) await expect(orientation.getByText(label, { exact: true })).toBeVisible();

  const geometry = await page.evaluate(() => {
    const root = document.documentElement;
    const shell = document.querySelector<HTMLElement>(".app-shell")!;
    const main = document.querySelector<HTMLElement>("main")!;
    const canvas = document.querySelector<HTMLElement>(".flow-canvas")!;
    const activeNode = document.querySelector<HTMLElement>(".journey-landmark.active")!;
    const topBar = document.querySelector<HTMLElement>(".flow-floating-bar")!;
    const controls = document.querySelector<HTMLElement>(".flow-canvas-controls")!;
    const footer = document.querySelector<HTMLElement>("body > #root > .app-shell > footer");
    const rect = (element: HTMLElement) => {
      const bounds = element.getBoundingClientRect();
      return { top: bounds.top, right: bounds.right, bottom: bounds.bottom, left: bounds.left, width: bounds.width, height: bounds.height };
    };
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      overflow: { x: root.scrollWidth > root.clientWidth + 1, y: root.scrollHeight > root.clientHeight + 1 },
      shell: rect(shell), main: rect(main), canvas: rect(canvas), active: rect(activeNode), topBar: rect(topBar), controls: rect(controls),
      footerDisplay: footer ? getComputedStyle(footer).display : "missing",
      activeContentScrollsInternally: activeNode.querySelector<HTMLElement>(".journey-node-body")!.scrollHeight >= activeNode.querySelector<HTMLElement>(".journey-node-body")!.clientHeight,
      rectangularNodes: Array.from(document.querySelectorAll<HTMLElement>(".journey-landmark")).every((node) => {
        const style = getComputedStyle(node);
        return style.borderRadius === "0px" && style.clipPath === "none" && style.transform === "none";
      }),
      decorativeFramesRemoved: Array.from(document.querySelectorAll<HTMLElement>(".journey-node-host")).every((node) => getComputedStyle(node, "::before").content === "none")
    };
  });

  expect(geometry.overflow).toEqual({ x: false, y: false });
  expect(geometry.shell.height).toBeCloseTo(geometry.viewport.height, 0);
  expect(geometry.canvas.width).toBeCloseTo(geometry.viewport.width, 0);
  expect(geometry.canvas.bottom).toBeLessThanOrEqual(geometry.viewport.height + 1);
  expect(geometry.active.right).toBeGreaterThan(0);
  expect(geometry.active.left).toBeLessThan(geometry.viewport.width);
  expect(geometry.active.bottom).toBeGreaterThan(geometry.topBar.bottom);
  expect(geometry.active.top).toBeLessThan(geometry.controls.top);
  expect(geometry.footerDisplay).toBe("none");
  expect(geometry.activeContentScrollsInternally).toBe(true);
  expect(geometry.rectangularNodes).toBe(true);
  expect(geometry.decorativeFramesRemoved).toBe(true);
  expect(await page.locator("body").textContent()).not.toMatch(/local_path|sha256|vendor_file_id|provider_file_id|FUTURE_TASK_SECRET/i);

  await page.getByRole("button", { name: "Overview" }).click();
  await expect(page.locator(".react-flow__minimap")).toBeVisible();
  await page.getByRole("button", { name: "Overview" }).click();
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0);

  await page.screenshot({ path: testInfo.outputPath(`flow-${testInfo.project.name}.png`), animations: "disabled" });
});

test("Flow keeps active work clear of persistent controls at the 200% effective viewport", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-768", "The 384x512 CSS viewport represents 768x1024 at actual desktop browser 200% zoom.");
  await page.setViewportSize({ width: 384, height: 512 });
  await openFlowDiagnostic(page);

  const activeFooter = page.locator(".journey-node-footer");
  const controls = page.getByRole("group", { name: "Journey canvas controls" });
  await expect(activeFooter).toBeVisible();
  await expect(controls).toBeVisible();

  const geometry = await page.evaluate(() => {
    const focus = document.querySelector<HTMLElement>(".journey-node-footer")!.getBoundingClientRect();
    const toolbar = document.querySelector<HTMLElement>(".flow-canvas-controls")!.getBoundingClientRect();
    const root = document.documentElement;
    return {
      overlaps: focus.right > toolbar.left && focus.left < toolbar.right && focus.bottom > toolbar.top && focus.top < toolbar.bottom,
      horizontalOverflow: root.scrollWidth > root.clientWidth + 1
    };
  });

  expect(geometry).toEqual({ overlaps: false, horizontalOverflow: false });
  await page.getByRole("button", { name: "Return to active" }).click();
  await expect(page.getByRole("button", { name: "Zoom out" })).not.toBeFocused();
});

test("Flow layout gestures persist independently and can be undone or tidied", async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  test.skip(testInfo.project.name !== "chromium-1024", "Independent layout mutation is exercised once; spatial rendering is covered by the viewport matrix.");
  const { studyId } = await openFlowDiagnostic(page);
  let rectCommitCount = 0;
  page.on("request", (request) => {
    if (request.method() !== "PATCH" || !request.url().endsWith("/flow-layout")) return;
    try {
      const body = request.postDataJSON() as { operations?: Array<{ kind?: string }> };
      if (body.operations?.some((operation) => operation.kind === "set_node_rect")) rectCommitCount += 1;
    } catch {
      // The assertion below reports a missing canonical layout commit.
    }
  });
  const recoveryBefore = await (await page.request.get(`/api/studies/${studyId}/recovery`)).json() as { studyVersion: number };
  const activeHost = page.locator(".react-flow__node:has(.journey-landmark.active)");
  await expect.poll(async () => {
    const first = await activeHost.boundingBox();
    await page.waitForTimeout(120);
    const second = await activeHost.boundingBox();
    if (!first || !second) return false;
    return Math.abs(first.x - second.x) < 1 && Math.abs(first.y - second.y) < 1
      && Math.abs(first.width - second.width) < 1 && Math.abs(first.height - second.height) < 1;
  }, { timeout: 5_000, message: "active Flow node should settle before pointer coordinates are captured" }).toBe(true);
  const before = await activeHost.boundingBox();
  expect(before).not.toBeNull();

  const derivedHeaders = page.locator(".journey-landmark.preview .node-drag-surface, .journey-landmark.collapsed_region .node-drag-surface, .journey-landmark.coach .node-drag-surface");
  await expect(derivedHeaders).not.toHaveCount(0);
  const previewHost = page.locator(".react-flow__node:has(.journey-landmark.preview)");
  const previewBefore = await previewHost.boundingBox();
  const previewHeader = await previewHost.locator(".node-drag-surface").boundingBox();
  expect(previewBefore).not.toBeNull();
  expect(previewHeader).not.toBeNull();
  await page.mouse.move(previewHeader!.x + previewHeader!.width / 2, previewHeader!.y + previewHeader!.height / 2);
  await page.mouse.down();
  await page.mouse.move(previewHeader!.x + previewHeader!.width / 2 + 120, previewHeader!.y + previewHeader!.height / 2 + 64, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await previewHost.boundingBox())?.x ?? 0).toBeGreaterThan(previewBefore!.x + 80);
  expect(rectCommitCount).toBe(0);
  const dragHandle = activeHost.locator(".node-drag-surface");
  const handle = await dragHandle.boundingBox();
  expect(handle).not.toBeNull();
  const dragSaved = page.waitForResponse((response) => isLayoutOperation(response, "set_node_rect"));
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle!.x + handle!.width / 2 - 280, handle!.y + handle!.height / 2 + 48, { steps: 8 });
  await page.mouse.up();
  expect((await dragSaved).ok()).toBe(true);
  await expect.poll(() => rectCommitCount, { message: "one pointer gesture should enqueue one complete Flow rectangle commit" }).toBe(1);

  const afterDrag = await activeHost.boundingBox();
  expect(afterDrag!.x).toBeLessThan(before!.x - 80);
  const protectedBody = activeHost.locator(".journey-node-body");
  const protectedBounds = await protectedBody.boundingBox();
  expect(protectedBounds).not.toBeNull();
  await page.mouse.move(protectedBounds!.x + 12, protectedBounds!.y + 12);
  await page.mouse.down();
  await page.mouse.move(protectedBounds!.x + 92, protectedBounds!.y + 52, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  expect(rectCommitCount).toBe(1);
  expect((await activeHost.boundingBox())?.x).toBeCloseTo(afterDrag!.x, 0);

  const layoutBeforeKeyboard = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { preference: { nodeRects: Record<string, { x: number; y: number; width: number; height: number }> } };
  await activeHost.locator(".journey-landmark").focus();
  const keyboardSaved = page.waitForResponse((response) => isLayoutOperation(response, "set_node_rect"));
  await activeHost.locator(".journey-landmark").press("Alt+ArrowDown");
  expect((await keyboardSaved).ok()).toBe(true);
  await expect.poll(() => rectCommitCount).toBe(2);
  const layoutAfterKeyboard = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { preference: { nodeRects: Record<string, { x: number; y: number; width: number; height: number }> } };
  expect(Object.entries(layoutAfterKeyboard.preference.nodeRects).some(([nodeId, rect]) => rect.y === (layoutBeforeKeyboard.preference.nodeRects[nodeId]?.y ?? Number.NaN) + 24)).toBe(true);

  const projectionForIndependentMove = await (await page.request.get(`/api/studies/${studyId}/flow`)).json() as { activeNodeId: string; nodes: Array<{ id: string; canonicalEntityId: string }> };
  const activeCanonicalForMove = projectionForIndependentMove.nodes.find((node) => node.id === projectionForIndependentMove.activeNodeId)?.canonicalEntityId;
  const earlierHost = page.locator(".react-flow__node:has(.journey-landmark.completed)").first();
  const earlierNodeId = await earlierHost.locator(".journey-landmark").getAttribute("data-flow-node-focus");
  const earlierCanonicalId = projectionForIndependentMove.nodes.find((node) => node.id === earlierNodeId)?.canonicalEntityId;
  expect(activeCanonicalForMove).toBeTruthy();
  expect(earlierCanonicalId).toBeTruthy();
  const earlierHeader = earlierHost.locator(".node-drag-surface");
  const earlierBounds = await earlierHeader.boundingBox();
  expect(earlierBounds).not.toBeNull();
  const layoutBeforeIndependentMove = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { preference: { nodeRects: Record<string, { x: number; y: number; width: number; height: number }> } };
  const independentMoveSaved = page.waitForResponse((response) => isLayoutOperation(response, "set_node_rect"));
  await page.mouse.move(earlierBounds!.x + earlierBounds!.width / 2, earlierBounds!.y + earlierBounds!.height / 2);
  await page.mouse.down();
  await page.mouse.move(earlierBounds!.x + earlierBounds!.width / 2 + 720, earlierBounds!.y + earlierBounds!.height / 2 - 64, { steps: 12 });
  await page.mouse.up();
  expect((await independentMoveSaved).ok()).toBe(true);
  await expect.poll(() => rectCommitCount).toBe(3);
  const layoutAfterIndependentMove = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { preference: { nodeRects: Record<string, { x: number; y: number; width: number; height: number }> } };
  expect(layoutAfterIndependentMove.preference.nodeRects[earlierCanonicalId!]!.x).toBeGreaterThan(layoutAfterIndependentMove.preference.nodeRects[activeCanonicalForMove!]!.x);
  expect(layoutAfterIndependentMove.preference.nodeRects[earlierCanonicalId!]!.y).toBeLessThan(layoutBeforeIndependentMove.preference.nodeRects[earlierCanonicalId!]!.y);
  for (const [nodeId, rect] of Object.entries(layoutBeforeIndependentMove.preference.nodeRects)) {
    if (nodeId === earlierCanonicalId) continue;
    expect(layoutAfterIndependentMove.preference.nodeRects[nodeId]).toEqual(rect);
  }

  const layoutAfterDrag = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { layoutRevision: number; preference: { nodeRects: Record<string, unknown> } };
  expect(layoutAfterDrag.layoutRevision).toBeGreaterThan(0);
  expect(Object.keys(layoutAfterDrag.preference.nodeRects).length).toBeGreaterThan(0);
  const recoveryAfterDrag = await (await page.request.get(`/api/studies/${studyId}/recovery`)).json() as { studyVersion: number };
  expect(recoveryAfterDrag.studyVersion).toBe(recoveryBefore.studyVersion);

  await activeHost.locator(".journey-landmark").focus();
  const projectionBeforeResize = await (await page.request.get(`/api/studies/${studyId}/flow`)).json() as { activeNodeId: string; nodes: Array<{ id: string; canonicalEntityId: string }> };
  const activeCanonicalId = projectionBeforeResize.nodes.find((node) => node.id === projectionBeforeResize.activeNodeId)?.canonicalEntityId;
  expect(activeCanonicalId).toBeTruthy();
  const layoutBeforeResize = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { preference: { nodeRects: Record<string, { x: number; y: number; width: number; height: number }>; manualSizedNodeIds: string[] } };
  const widthBefore = layoutBeforeResize.preference.nodeRects[activeCanonicalId!]?.width;
  expect(widthBefore).toBeDefined();
  const resizeSaved = page.waitForResponse((response) => isLayoutOperation(response, "set_node_rect"));
  const resizeHandle = activeHost.locator(".flow-resize-handle.bottom.right");
  await expect(resizeHandle).toBeVisible();
  const resizeBounds = await resizeHandle.boundingBox();
  expect(resizeBounds).not.toBeNull();
  await page.mouse.move(resizeBounds!.x + resizeBounds!.width / 2, resizeBounds!.y + resizeBounds!.height / 2);
  await page.mouse.down();
  await page.mouse.move(resizeBounds!.x + resizeBounds!.width / 2 + 120, resizeBounds!.y + resizeBounds!.height / 2 + 80, { steps: 8 });
  await page.mouse.up();
  expect((await resizeSaved).ok()).toBe(true);
  const layoutAfterResize = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { preference: { nodeRects: Record<string, { x: number; y: number; width: number; height: number }>; manualSizedNodeIds: string[] } };
  expect(layoutAfterResize.preference.nodeRects[activeCanonicalId!]?.width).toBeGreaterThan(widthBefore!);
  expect(layoutAfterResize.preference.manualSizedNodeIds).toContain(activeCanonicalId);
  for (const [nodeId, rect] of Object.entries(layoutBeforeResize.preference.nodeRects)) {
    if (nodeId === activeCanonicalId) continue;
    expect(layoutAfterResize.preference.nodeRects[nodeId]).toEqual(rect);
  }

  const autoSaved = page.waitForResponse((response) => isLayoutOperation(response, "set_node_sizing"));
  await activeHost.getByRole("button", { name: "Fit" }).click();
  expect((await autoSaved).ok()).toBe(true);
  const layoutAfterFit = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { preference: { manualSizedNodeIds: string[] } };
  expect(layoutAfterFit.preference.manualSizedNodeIds).not.toContain(activeCanonicalId);

  await page.getByRole("button", { name: "More" }).click();
  const undoFitSaved = page.waitForResponse((response) => isLayoutOperation(response, "set_node_sizing"));
  await page.getByRole("button", { name: "Undo layout change" }).click();
  expect((await undoFitSaved).ok()).toBe(true);
  const layoutAfterFitUndo = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { preference: { manualSizedNodeIds: string[] } };
  expect(layoutAfterFitUndo.preference.manualSizedNodeIds).toContain(activeCanonicalId);

  await page.getByRole("button", { name: "More" }).click();
  const undoResizeSaved = page.waitForResponse((response) => isLayoutOperation(response, "set_node_rect"));
  await page.getByRole("button", { name: "Undo layout change" }).click();
  expect((await undoResizeSaved).ok()).toBe(true);
  const layoutAfterUndo = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { preference: { nodeRects: Record<string, { width: number }>; manualSizedNodeIds: string[] } };
  expect(layoutAfterUndo.preference.nodeRects[activeCanonicalId!]?.width).toBe(widthBefore);
  expect(layoutAfterUndo.preference.manualSizedNodeIds).not.toContain(activeCanonicalId);

  await page.getByRole("button", { name: "More" }).click();
  const tidySaved = page.waitForResponse((response) => isLayoutOperation(response, "reset_layout"));
  await page.getByRole("button", { name: "Tidy canvas" }).click();
  expect((await tidySaved).ok()).toBe(true);
  const layoutAfterTidy = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { preference: { nodeRects: Record<string, unknown> } };
  expect(layoutAfterTidy.preference.nodeRects).toEqual({});
});

test("saving a Flow layout does not replay node geometry or the canvas camera", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  test.skip(testInfo.project.name !== "chromium-1024", "Save reconciliation stability is exercised once in a real browser.");
  await page.route("**/api/studies/*/flow-layout", async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      try {
        const body = request.postDataJSON() as { operations?: Array<{ kind?: string }> };
        if (body.operations?.some((operation) => operation.kind === "set_node_rect")) {
          await new Promise((resolve) => setTimeout(resolve, 900));
        }
      } catch {
        // Let malformed requests reach the server so the product reports them.
      }
    }
    await route.continue();
  });
  await openFlowDiagnostic(page);
  const active = page.locator(".react-flow__node:has(.journey-landmark.active)");
  await expect.poll(async () => {
    const first = await active.boundingBox();
    await page.waitForTimeout(100);
    const second = await active.boundingBox();
    return Boolean(first && second
      && Math.abs(first.x - second.x) < 0.5
      && Math.abs(first.y - second.y) < 0.5
      && Math.abs(first.width - second.width) < 0.5
      && Math.abs(first.height - second.height) < 0.5);
  }, { timeout: 8_000, message: "active Flow node should settle before save-stability sampling" }).toBe(true);

  const landmark = active.locator(".journey-landmark");
  await landmark.focus();
  const saved = page.waitForResponse((response) => isLayoutOperation(response, "set_node_rect"));
  await landmark.press("Alt+ArrowRight");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const stability = page.evaluate(async () => {
    const node = document.querySelector<HTMLElement>(".react-flow__node:has(.journey-landmark.active)")!;
    const viewport = document.querySelector<HTMLElement>(".react-flow__viewport")!;
    const baseline = node.getBoundingClientRect();
    const baselineTransform = viewport.style.transform;
    let maximumNodeDelta = 0;
    let cameraChanged = false;
    for (let frame = 0; frame < 120; frame += 1) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const current = node.getBoundingClientRect();
      maximumNodeDelta = Math.max(maximumNodeDelta,
        Math.abs(current.x - baseline.x),
        Math.abs(current.y - baseline.y),
        Math.abs(current.width - baseline.width),
        Math.abs(current.height - baseline.height));
      cameraChanged ||= viewport.style.transform !== baselineTransform;
    }
    return { maximumNodeDelta, cameraChanged };
  });
  expect((await saved).ok()).toBe(true);
  await expect(page.locator(".flow-save-state")).toHaveText("Layout saved");
  expect(await stability).toEqual({ maximumNodeDelta: 0, cameraChanged: false });
});

test("Flow preserves native editing, independent presentation revisions, and valid focused-node reload", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  test.skip(testInfo.project.name !== "chromium-1024", "Keyboard ownership and persistence are exercised once in a real browser.");
  const { studyId } = await openFlowDiagnostic(page);
  const response = page.locator(".journey-landmark.active textarea").first();
  await expect(response).toBeVisible();
  await response.fill("alpha beta");
  await response.focus();
  await response.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(6, 6));
  await response.press("ArrowLeft");
  expect(await response.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(5);
  await response.type("X");
  await response.press("Control+z");
  await expect(response).toHaveValue("alpha beta");
  await response.press("Escape");
  await expect(response).toBeFocused();

  const inactive = page.locator(".journey-landmark:not(.active):not(.preview):not(.collapsed_region)").first();
  const focusedNodeId = await inactive.getAttribute("data-flow-node-focus");
  expect(focusedNodeId).toBeTruthy();
  const focusSaved = page.waitForResponse((candidate) => isLayoutOperation(candidate, "set_focused_node"));
  await inactive.focus();
  expect((await focusSaved).ok()).toBe(true);
  const savedLayout = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { preference: { focusedNodeId: string | null } };
  expect(savedLayout.preference.focusedNodeId).toBe(focusedNodeId);
  const keyboardLayoutSaved = page.waitForResponse((candidate) => isLayoutOperation(candidate, "set_node_rect"));
  await inactive.press("Alt+ArrowRight");
  expect((await keyboardLayoutSaved).ok()).toBe(true);
  const projection = await (await page.request.get(`/api/studies/${studyId}/flow`)).json() as { nodes: Array<{ id: string; canonicalEntityId: string }> };
  const focusedCanonicalId = projection.nodes.find((node) => node.id === focusedNodeId)?.canonicalEntityId;
  expect(focusedCanonicalId).toBeTruthy();
  const persistedLayout = await (await page.request.get(`/api/studies/${studyId}/flow-layout`)).json() as { preference: { nodeRects: Record<string, { x: number; y: number }> } };
  const persistedRect = persistedLayout.preference.nodeRects[focusedCanonicalId!];
  expect(persistedRect).toBeDefined();

  const recoveryBefore = await (await page.request.get(`/api/studies/${studyId}/recovery`)).json() as { studyVersion: number; presentationRevision: number };
  const classicSaved = page.waitForResponse((candidate) => candidate.request().method() === "PUT" && candidate.url().endsWith("/presentation"));
  await page.getByRole("button", { name: "Classic", exact: true }).click();
  expect((await classicSaved).ok()).toBe(true);
  const classicRecovery = await (await page.request.get(`/api/studies/${studyId}/recovery`)).json() as { studyVersion: number; presentationRevision: number };
  expect(classicRecovery.studyVersion).toBe(recoveryBefore.studyVersion);
  expect(classicRecovery.presentationRevision).toBe(recoveryBefore.presentationRevision + 1);
  const flowSaved = page.waitForResponse((candidate) => candidate.request().method() === "PUT" && candidate.url().endsWith("/presentation"));
  await page.getByRole("button", { name: "Flow", exact: true }).click();
  expect((await flowSaved).ok()).toBe(true);

  await page.reload();
  await page.locator(".study-history li").first().getByRole("button", { name: "Resume" }).click();
  await expect(page.locator(".flow-journey")).toBeVisible();
  await expect(page.locator(`[data-flow-node-focus="${focusedNodeId}"]`)).toHaveAttribute("tabindex", "0");
  const restoredWorldPosition = await page.locator(`.react-flow__node:has([data-flow-node-focus="${focusedNodeId}"])`).evaluate((element: HTMLElement) => {
    const match = element.style.transform.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/);
    return match ? { x: Number(match[1]), y: Number(match[2]) } : null;
  });
  expect(restoredWorldPosition?.x).toBeCloseTo(persistedRect!.x, 3);
  expect(restoredWorldPosition?.y).toBeCloseTo(persistedRect!.y, 3);
});

test("collapsed Flow history opens the shared Outline projection", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  test.skip(testInfo.project.name !== "chromium-1024", "The typed collapsed-region route is exercised once.");
  await completeFlowInstruction(page);
  await page.getByRole("button", { name: "Begin evidence checkpoint" }).click();
  const equalityMove = page.getByLabel(/Subtract .* from both sides/);
  await equalityMove.focus();
  await equalityMove.press("Space");
  await expect(equalityMove).toBeChecked();
  await page.getByRole("button", { name: "Evaluate this response" }).click();
  await expect(page.locator(".status-pulse")).toHaveCount(0);
  await page.locator(".journey-landmark.active textarea").fill("Subtract the offset from both sides, then divide both sides by the coefficient because each reversible operation preserves equality.");
  await page.getByRole("button", { name: "Evaluate this response" }).click();
  await expect(page.locator(".status-pulse")).toHaveCount(0);
  const openOutline = page.getByRole("button", { name: "Use Outline for the full history" });
  await expect(openOutline).toBeVisible();
  await openOutline.focus();
  await openOutline.press("Enter");
  await expect(page.getByRole("list", { name: "Sequential checkpoint outline" })).toBeVisible();
});

async function openFlowDiagnostic(page: Page): Promise<{ studyId: string }> {
  await page.goto("/");
  await page.getByRole("button", { name: "Help me learn this" }).click();
  await page.getByLabel("Question text").fill("Solve 2x + 5 = 17 and explain why each operation is valid.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  const selected = page.waitForResponse((response) => response.request().method() === "PUT" && /\/studies\/[^/]+\/presentation$/.test(new URL(response.url()).pathname));
  await page.getByRole("button", { name: /Flow Tutorial/ }).click();
  const response = await selected;
  expect(response.ok()).toBe(true);
  const studyId = new URL(response.url()).pathname.split("/")[3];
  if (!studyId) throw new Error("Flow selection did not identify the study.");
  await expect(page.locator(".flow-journey")).toBeVisible();
  await expect(page.locator(".journey-landmark.active")).toBeVisible({ timeout: 15_000 });
  return { studyId };
}

function isLayoutOperation(response: PlaywrightResponse, kind: "set_node_rect" | "reset_layout" | "set_focused_node"): boolean {
  if (response.request().method() !== "PATCH" || !response.url().endsWith("/flow-layout")) return false;
  try {
    const body = response.request().postDataJSON() as { operations?: Array<{ kind?: string }> };
    return body.operations?.some((operation) => operation.kind === kind) === true;
  } catch {
    return false;
  }
}

async function completeFlowInstruction(page: Page): Promise<void> {
  await openFlowDiagnostic(page);
  await page.getByRole("button", { name: "Skip" }).click();
  await page.getByRole("button", { name: "Open the instructional route" }).click();
  await expect(page.locator(".status-pulse")).toHaveCount(0);
  const challenge = page.getByRole("button", { name: "Challenge me" });
  await expectControlInsideFlowCanvas(page, challenge);
  await challenge.click();
  const answers = [
    "I get 4 and check it in the original relation because substitution preserves equality.",
    "The same reversible operation keeps both expressions equal because they represent one value.",
    "The move is valid because we subtract the same quantity from both sides.",
    "Subtract five from both sides, divide both sides by two, and check x equals six in the original equation."
  ];
  for (const [index, answer] of answers.entries()) {
    const activeWaypoint = page.locator(".journey-landmark.active");
    const activeWaypointId = await activeWaypoint.getAttribute("data-flow-node-focus");
    expect(activeWaypointId).toBeTruthy();
    const input = activeWaypoint.locator("textarea");
    await input.fill(answer);
    const submit = activeWaypoint.getByRole("button", { name: "Use this response" });
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(page.locator(".status-pulse")).toHaveCount(0);
    if (index < answers.length - 1) {
      await expect.poll(() => page.locator(".journey-landmark.active").getAttribute("data-flow-node-focus"), {
        message: "the next parent-owned Flow form should replace the submitted waypoint"
      }).not.toBe(activeWaypointId);
    }
  }
  await expect(page.getByRole("heading", { name: "Ready for an evidence checkpoint." })).toBeVisible();
}

async function expectControlInsideFlowCanvas(page: Page, control: Locator): Promise<void> {
  await expect.poll(async () => {
    const [controlBounds, canvasBounds] = await Promise.all([
      control.boundingBox(),
      page.locator(".flow-canvas").boundingBox()
    ]);
    if (!controlBounds || !canvasBounds) return `outside:${JSON.stringify({ controlBounds, canvasBounds })}`;
    const inside = controlBounds.x >= canvasBounds.x
      && controlBounds.y >= canvasBounds.y
      && controlBounds.x + controlBounds.width <= canvasBounds.x + canvasBounds.width
      && controlBounds.y + controlBounds.height <= canvasBounds.y + canvasBounds.height;
    return `${inside ? "inside" : "outside"}:${JSON.stringify({ controlBounds, canvasBounds })}`;
  }, { timeout: 5_000, message: "the active Flow control should be fitted inside the visible canvas" }).toMatch(/^inside:/);
}
