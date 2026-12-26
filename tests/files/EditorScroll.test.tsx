import { expect, open, test } from "nsh/test";

const options = { platform: "macos" as const, width: 800, height: 400 };

function metric(app: Awaited<ReturnType<typeof open>>, prefix: string): number {
  const found = app.texts().find((text) => text.startsWith(prefix));
  return found ? Number(found.slice(prefix.length)) : Number.NaN;
}

test("MountedEditor persists scroll via native onScroll and restores across remounts and find bar toggles", async () => {
  const app = await open("./fixtures/EditorScrollFixture.tsx", options);
  try {
    await app.waitFor("id:scroll-editor");
    expect(metric(app, "saved-y:")).toBe(0);

    // Programmatic scroll (no wheel event) reports immediately via Editor.onScroll.
    await app.press("id:scroll-down");
    await app.waitUntil(() => metric(app, "saved-y:") >= 200);
    const savedBeforeUnmount = metric(app, "saved-y:");

    // Toggle find and replace (exercises scrollbarInset updates) while keeping scroll intact.
    await app.press("id:toggle-find");
    await app.press("id:toggle-replace");
    await app.press("id:toggle-find");

    // Unmount and remount MountedEditor: saved scroll must survive initial layout and restore.
    await app.press("id:toggle-mount");
    await app.waitUntil(() => !app.shows("id:scroll-editor"));
    await app.press("id:toggle-mount");
    await app.waitFor("id:scroll-editor");

    await app.press("id:read-offset");
    await app.waitUntil(() => metric(app, "observed-y:") >= 200);
    expect(Math.abs(metric(app, "observed-y:") - savedBeforeUnmount)).toBeLessThanOrEqual(4);
    expect(Math.abs(metric(app, "saved-y:") - savedBeforeUnmount)).toBeLessThanOrEqual(4);
  } finally {
    app.dispose();
  }
});

test("MountedEditor persists folded ranges across remounts via onFoldChange and setFolds", async () => {
  const app = await open("./fixtures/EditorScrollFixture.tsx", options);
  try {
    await app.waitFor("id:scroll-editor");
    await app.press("id:fold-first");
    await app.press("id:read-folds");
    await app.waitUntil(() => app.texts().includes("observed-folds:0-3"));

    // Unmount and remount MountedEditor: saved folds must restore without losing state.
    await app.press("id:toggle-mount");
    await app.waitUntil(() => !app.shows("id:scroll-editor"));
    await app.press("id:toggle-mount");
    await app.waitFor("id:scroll-editor");

    await app.press("id:read-folds");
    await app.waitUntil(() => app.texts().includes("observed-folds:0-3"));
  } finally {
    app.dispose();
  }
});
