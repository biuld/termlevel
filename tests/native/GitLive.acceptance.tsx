import { expect, open, test } from "nsh/test";

test("native group rows toggle and show the group initial in the compact sidebar", async () => {
  const app = await open("./tests/workspace/fixtures/GitLiveFixture.tsx", {
    platform: "macos", width: 1200, height: 780, colorScheme: "dark",
  });
  try {
    await app.waitFor("id:files-tab-group-1");
    await app.waitFor("id:changes-sidebar");
    await app.hover("id:group-workspace-group-1");
    await app.screenshot("artifacts/sidebar-group-idle-native.png");
    await app.hover("id:group-group-1");
    await app.screenshot("artifacts/sidebar-group-hover-native.png");
    await app.press("id:group-group-1");
    expect(app.shows("id:files-tab-group-1")).toBe(false);
    expect(app.shows("id:files-view")).toBe(true);
    await app.keyboard.press("space");
    await app.waitFor("id:files-tab-group-1");
    await app.rightClick("id:group-group-1");
    await app.waitFor("id:group-editor");
    expect(app.shows("id:files-tab-group-1")).toBe(true);
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:group-editor"));
    await app.press("id:editor-mode-history");
    await app.waitFor("id:history-panel");
    await app.press("id:group-group-1");
    await app.press("id:toggle-sidebar");
    await app.hover("id:files-view");
    await app.waitFor("id:group-group-1 >> text:T");
    expect(app.shows("id:group-group-1 >> text:Termlevel")).toBe(false);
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

    await app.hover("id:files-tab-group-1");
    await app.press("id:close-files-group-1");
    await app.press("id:workspace-ungrouped");
    await app.press("id:group-group-1");
    await app.waitFor("id:empty-state >> text:Open a terminal in this group.");
    expect(app.shows("id:group-workspace-group-1")).toBe(true);
  } finally {
    app.dispose();
  }
});

test("Editor reads the real repository through the system git CLI", async () => {
  const app = await open("./tests/workspace/fixtures/GitLiveFixture.tsx", {
    platform: "macos", width: 1200, height: 780, colorScheme: "dark",
  });
  try {
    await app.waitFor("id:files-view");
    await app.waitFor("id:changes-sidebar");
    await app.wait(600);
    await app.screenshot("artifacts/dashboard-git-live.png");
    await app.hover("id:files-tab-group-1");
    await app.screenshot("artifacts/git-tab-hover-title.png");
    await app.hover("id:close-files-group-1");
    await app.screenshot("artifacts/git-tab-hover-close.png");
    await app.press("id:editor-mode-history");
    await app.waitFor("id:history-panel");
    await app.press("id:toggle-sidebar");
    await app.waitFor("id:files-tab-group-1");
    await app.screenshot("artifacts/git-tabs-compact.png");
    await app.press("id:workspace-ungrouped");
    await app.waitFor("id:empty-state");
    await app.hover("id:empty-state");
    await app.screenshot("artifacts/ungrouped-compact.png");
    await app.rightClick("id:group-group-1");
    await app.press("id:group-editor-open-workspace");
    await app.waitFor("id:history-panel");
    await app.press("id:toggle-sidebar");
    await app.wait(600);
    await app.screenshot("artifacts/dashboard-history-live.png");
    if (app.shows("id:worktree-context-trigger")) {
      await app.press("id:worktree-context-trigger");
      await app.wait(400);
      await app.screenshot("artifacts/dashboard-history-worktrees.png");
      await app.press("id:worktree-context-trigger");
    }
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
    await app.press("id:fixture-diff-layout-split");
    await app.waitFor("id:changes-diff-split");
    await app.screenshot("artifacts/changes-diff-split-fixture.png");
    await app.setViewport(700, 700);
    await app.screenshot("artifacts/changes-diff-split-fixture-narrow.png");
    await app.press("id:fixture-diff-layout-unified");
    await app.waitFor("id:changes-diff-unified");
  } finally {
    app.dispose();
  }
});
