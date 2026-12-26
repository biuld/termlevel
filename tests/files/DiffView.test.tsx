import { DiffView } from "nsh/base";
import { expect, open, test } from "nsh/test";

const options = { platform: "macos" as const, width: 900, height: 420 };

function metric(app: Awaited<ReturnType<typeof open>>, prefix: string): number {
  const found = app.texts().find((text) => text.startsWith(prefix));
  return found ? Number(found.slice(prefix.length)) : Number.NaN;
}

test("ChangeDiffPane toggles ignoreWhitespace and preserves scroll via DiffView.onScroll", async () => {
  const app = await open("./fixtures/DiffViewFixture.tsx", options);
  try {
    await app.waitFor("id:changes-diff-unified");
    expect(app.texts()).toContain("ws:false");

    // Toggle ignoreWhitespace from the diff sub-header button.
    await app.press("id:diff-ignore-whitespace");
    await app.waitFor("text:ws:true");

    // Programmatic scroll persists immediately via DiffView.onScroll.
    await app.press("id:diff-scroll-down");
    await app.waitUntil(() => metric(app, "saved-y:") >= 200);
    const savedBeforeUnmount = metric(app, "saved-y:");

    // Unmount and remount ChangeDiffPane: scroll offset restores cleanly.
    await app.press("id:diff-toggle-mount");
    await app.waitUntil(() => !app.shows("id:changes-diff-unified"));
    await app.press("id:diff-toggle-mount");
    await app.waitFor("id:changes-diff-unified");

    await app.press("id:diff-read-offset");
    await app.waitUntil(() => metric(app, "observed-y:") >= 200);
    expect(Math.abs(metric(app, "observed-y:") - savedBeforeUnmount)).toBeLessThanOrEqual(4);
    expect(Math.abs(metric(app, "saved-y:") - savedBeforeUnmount)).toBeLessThanOrEqual(4);
  } finally {
    app.dispose();
  }
});

test("ChangeDiffPane renders full old/new file texts via diffContent with expandable context", async () => {
  const app = await open("./fixtures/DiffViewFixture.tsx", options);
  try {
    await app.waitFor("id:changes-diff-unified");
    await app.press("id:diff-toggle-python");
    await app.waitFor("text:src/views.py");
    await app.waitFor("id:changes-diff-unified");
    // Full-text DiffView renders an expandable separator ("⋯ 7") for the hidden docstring lines above hunk 1
    // (patch-only mode starts at line 9 and cannot expand hidden lines outside the unified diff hunk).
    await app.waitUntil(() => app.texts().some((text) => text.includes("Literal")));
    await app.waitFor("text:Line 8.");
    await app.waitFor("text:⋯ 7");
    await app.press("text:⋯ 7");
    await app.waitUntil(() => app.texts().some((text) => text.includes("Module docstring opening on line 1.")));
  } finally {
    app.dispose();
  }
});

test("ChangeDiffPane reveals a target line via DiffView.revealLine in both full-text and patch-only modes", async () => {
  const app = await open("./fixtures/DiffViewFixture.tsx", options);
  try {
    await app.waitFor("id:changes-diff-unified");
    // Patch-only mode: revealing line 60 scrolls down to center that line.
    await app.press("id:diff-reveal-line-60");
    await app.waitFor("text:reveal-consumed:1");
    await app.press("id:diff-read-offset");
    await app.waitUntil(() => metric(app, "observed-y:") >= 200);

    // Full-text mode: revealing line 0 automatically expands collapsed unchanged docstring lines.
    await app.press("id:diff-toggle-python");
    await app.waitFor("text:src/views.py");
    await app.waitFor("text:⋯ 7");
    await app.press("id:diff-reveal-line-0");
    await app.waitFor("text:reveal-consumed:2");
    await app.waitUntil(() => app.texts().some((text) => text.includes("Module docstring opening on line 1.")));
  } finally {
    app.dispose();
  }
});

test("DiffView.stats reports added, deleted, and hunk counts without mounting", () => {
  const stats = DiffView.stats("one\ntwo\nthree\n", "one\ntwo-edited\nthree\nfour\n");
  expect(stats.added).toBe(2);
  expect(stats.deleted).toBe(1);
  expect(stats.hunks).toBe(2);
});
