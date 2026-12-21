import { expect, open, test } from "nsh/test";

const options = { width: 1280, height: 820, colorScheme: "dark" as const };

test("editor worktree switcher inspects linked worktree diffs, vs-main review, and source in one shared DockArea", async () => {
  const app = await open("./fixtures/WorktreeReviewFixture.tsx", options);
  try {
    // Workspace sidebar stays focused on sessions and the single group Editor entry.
    expect(app.shows("id:sidebar-worktrees-group-1")).toBe(false);

    // Opening Editor reveals the compact 1-row Worktree context switcher for multi-worktree repos.
    await app.press("id:titlebar-editor");
    await app.waitFor("id:files-panel");
    await app.waitFor("id:worktree-context-bar");
    await app.press("id:worktree-context-trigger");
    await app.waitFor("id:worktree-switcher-popover");
    await app.waitFor("id:worktree-switch-wt-auth");
    await app.waitFor("id:worktree-switch-wt-ui");
    expect(app.texts()).toContain("+2 · 1M · 1?");
    expect(app.texts()).toContain("+1");

    // Selecting a linked worktree scopes Changes to that worktree without duplicating the branch header.
    await app.press("id:worktree-switch-wt-auth");
    await app.press("id:editor-mode-changes");
    await app.waitFor("id:changes-sidebar");
    await app.waitFor("id:change-file-src-auth-ts");

    // Clicking a changed file opens its Diff tab tagged with the linked worktree prefix.
    await app.press("id:change-file-src-auth-ts");
    await app.waitFor("id:editor-tab-diff-src-auth-ts");
    await app.waitFor("id:changes-diff-worktree-badge");
    await app.waitFor("id:changes-diff-unified");

    // Switching Changes to `vs main` shows commits ahead and cumulative files against main.
    await app.waitFor("id:changes-mode-base");
    await app.press("id:changes-mode-base");
    await app.waitFor("id:changes-compare-section");
    await app.waitFor("id:compare-commit-ccccccc");
    await app.waitFor("id:compare-change-file-src-auth-ts");
    await app.press("id:compare-change-file-src-auth-ts");
    await app.waitFor("id:diff-scope-base");

    // Opening source from the linked worktree Diff opens an editable tab inside the same DockArea.
    await app.press("id:changes-open-file");
    await app.waitFor("id:files-editor");
    expect(app.value("id:files-editor")).toContain("agent-oauth");
    await app.waitFor("id:breadcrumb-worktree");
    await app.waitFor("id:editor-status-worktree");

    // Returning to main preserves the cross-worktree Diff and source tabs in the shared DockArea.
    await app.press("id:worktree-back-to-main");
    await app.waitFor("id:editor-tab-diff-src-auth-ts");
    await app.waitFor("id:editor-tab-wt-wt-auth-src-auth-ts");
  } finally {
    app.dispose();
  }
});
