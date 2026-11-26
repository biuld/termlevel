import { expect, open, test } from "nsh/test";

test("native group rows toggle and show the group initial in the compact sidebar", async () => {
  const app = await open("./tests/workspace/fixtures/GitLiveFixture.tsx", {
    platform: "macos", width: 1200, height: 780, colorScheme: "dark",
  });
  try {
    await app.waitFor("id:git-tab-group-1-changes");
    await app.waitUntil(() =>
      app.texts().some((text) => text === "Changed files" || text === "Working tree clean"));
    await app.hover("id:group-workspace-group-1");
    await app.screenshot("artifacts/sidebar-group-idle-native.png");
    await app.hover("id:group-group-1");
    await app.screenshot("artifacts/sidebar-group-hover-native.png");
    await app.press("id:group-group-1");
    expect(app.shows("id:git-tab-group-1-changes")).toBe(false);
    expect(app.shows("id:git-view")).toBe(true);
    await app.keyboard.press("space");
    await app.waitFor("id:git-tab-group-1-changes");
    await app.rightClick("id:group-group-1");
    await app.waitFor("id:group-editor");
    expect(app.shows("id:git-tab-group-1-changes")).toBe(true);
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:group-editor"));
    await app.press("id:titlebar-git");
    await app.chooseMenuItem("History");
    await app.waitFor("id:git-tab-group-1-history");
    await app.press("id:group-group-1");
    await app.press("id:toggle-sidebar");
    await app.hover("id:git-view");
    await app.waitFor("id:group-group-1 >> text:T");
    expect(app.shows("id:group-group-1 >> text:Termlevel")).toBe(false);
    await app.waitFor("id:group-hidden-group-1 >> text:+1");
    await app.screenshot("artifacts/sidebar-group-20pt-native.png");

    await app.press("id:toggle-sidebar");
    await app.rightClick("id:group-group-1");
    await app.waitFor("id:group-name-input");
    const title = "Termlevel release planning and macOS compatibility";
    await app.clear("id:group-name-input");
    await app.paste("id:group-name-input", { text: title });
    expect(app.value("id:group-name-input")).toBe(title);
    await app.press("id:group-editor-open-workspace");
    await app.waitUntil(() => !app.shows("id:group-editor"));
    await app.screenshot("artifacts/sidebar-balance-long-name-native.png");

    await app.hover("id:git-tab-group-1-changes");
    await app.press("id:close-git-group-1-changes");
    await app.press("id:close-git-group-1-history");
    await app.press("id:workspace-ungrouped");
    await app.press("id:group-group-1");
    await app.waitFor("id:empty-state >> text:Open a terminal in this group.");
    expect(app.shows("id:group-workspace-group-1")).toBe(true);
  } finally {
    app.dispose();
  }
});

test("Git tabs read the real repository through the system git CLI", async () => {
  const app = await open("./tests/workspace/fixtures/GitLiveFixture.tsx", {
    platform: "macos", width: 1200, height: 780, colorScheme: "dark",
  });
  try {
    await app.waitFor("id:git-view");
    await app.waitUntil(() =>
      app.texts().some((text) => text === "Changed files" || text === "Working tree clean"));
    await app.wait(600);
    await app.screenshot("artifacts/dashboard-git-live.png");
    await app.hover("id:git-tab-group-1-changes");
    await app.screenshot("artifacts/git-tab-hover-title.png");
    await app.hover("id:close-git-group-1-changes");
    await app.screenshot("artifacts/git-tab-hover-close.png");
    await app.press("id:titlebar-git");
    await app.chooseMenuItem("History");
    await app.waitFor("id:history-panel");
    await app.press("id:toggle-sidebar");
    await app.waitFor("id:git-tab-group-1-changes");
    await app.waitFor("id:git-tab-group-1-history");
    await app.screenshot("artifacts/git-tabs-compact.png");
    await app.press("id:git-tab-group-1-changes");
    await app.press("id:git-tab-group-1-history");
    await app.press("id:workspace-ungrouped");
    await app.waitFor("id:empty-state");
    await app.hover("id:empty-state");
    await app.screenshot("artifacts/ungrouped-compact.png");
    await app.rightClick("id:group-group-1");
    await app.press("id:group-editor-open-workspace");
    await app.waitFor("id:history-panel");
    await app.press("id:toggle-sidebar");
    await app.waitUntil(() => app.texts().some((text) => text === "All branches"));
    await app.wait(600);
    await app.screenshot("artifacts/dashboard-history-live.png");
    await app.press("id:history-tab-worktrees");
    await app.wait(400);
    await app.screenshot("artifacts/dashboard-history-worktrees.png");
    await app.setViewport(920, 680);
    await app.wait(500);
    await app.screenshot("artifacts/dashboard-history-920.png");
    await app.setViewport(1600, 900);
    await app.wait(500);
    await app.screenshot("artifacts/dashboard-history-wide.png");
    await app.press("id:history-commit-45aba59");
    await app.wait(600);
    await app.screenshot("artifacts/dashboard-history-45aba59.png");
  } finally {
    app.dispose();
  }
});


test("Changes switches diff layouts in a native window", async () => {
  const app = await open("./tests/workspace/fixtures/GitStatesFixture.tsx", {
    platform: "macos", width: 1200, height: 780, colorScheme: "dark",
  });
  try {
    await app.waitFor("id:changes-diff-unified");
    await app.press("id:diff-layout-split");
    await app.waitFor("id:changes-diff-split");
    await app.screenshot("artifacts/changes-diff-split-fixture.png");
    await app.setViewport(700, 700);
    await app.screenshot("artifacts/changes-diff-split-fixture-narrow.png");
    await app.press("id:diff-layout-unified");
    await app.waitFor("id:changes-diff-unified");
  } finally {
    app.dispose();
  }
});
