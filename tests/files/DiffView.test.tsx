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

test("DiffView.stats reports added, deleted, and hunk counts without mounting", () => {
  const stats = DiffView.stats("one\ntwo\nthree\n", "one\ntwo-edited\nthree\nfour\n");
  expect(stats.added).toBe(2);
  expect(stats.deleted).toBe(1);
  expect(stats.hunks).toBe(2);
});
