import { expect, open, test } from "nsh/test";

const options = {
  platform: "macos" as const,
  width: 1200,
  height: 780,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

test("commit search opens on demand, counts loaded matches and clears on close", async () => {
  const app = await open("./fixtures/HistoryStatesFixture.tsx", options);
  await app.press("id:dashboard-view-history");
  await app.waitFor("id:history-search-open");
  expect(app.shows("id:history-search")).toBe(false);
  await app.press("id:history-search-open");
  await app.type("id:history-search", "Group commits");
  await app.waitFor("text:1/4");
  expect(app.shows("text:Initial commit")).toBe(false);
  await app.press("id:history-search-close");
  expect(app.shows("id:history-search")).toBe(false);
  await app.waitFor("text:Initial commit");
  await app.press("id:history-search-open");
  await app.keyboard.press("escape");
  expect(app.shows("id:history-search")).toBe(false);
  await app.press("id:history-search-open");
  await app.type("id:history-search", "Older match");
  await app.waitFor("id:history-load-more-empty");
  await app.press("id:history-load-more-empty");
  await app.waitFor("text:Older match");
  app.dispose();
});

test("branch actions stay in one fixed toolbar as the selected branch changes", async () => {
  const app = await open("./fixtures/HistoryStatesFixture.tsx", options);
  await app.press("id:dashboard-view-history");
  await app.waitFor("id:history-branch-actions");
  for (const id of ["history-checkout", "history-branch-worktree", "history-delete-branch"]) expect(app.shows(`id:${id}`)).toBe(true);
  await app.press("id:history-branch-refs-remotes-origin-main");
  expect(app.shows("id:history-branch-actions")).toBe(true);
  expect(app.texts()).not.toContain("remote branch");
  await app.press("id:history-branch-refs-heads-main");
  expect(app.texts()).not.toContain("local branch");
  app.dispose();
});

test("branch loading keeps the history toolbar in place", async () => {
  const app = await open("./fixtures/HistoryStatesFixture.tsx", options);
  await app.press("id:dashboard-view-history");
  await app.waitFor("id:history-search-open");
  expect(app.shows("id:history-refresh")).toBe(false);
  expect(app.shows("id:history-tab-refresh")).toBe(false);
  await app.press("id:history-filter-branch");
  await app.waitFor("id:history-scope-refs-remotes-origin-main");
  await app.press("id:history-scope-refs-remotes-origin-main");
  await app.waitFor("id:history-refreshing");
  for (const id of ["history-fetch", "history-pull", "history-push", "history-search-open"]) expect(app.shows(`id:${id}`)).toBe(true);
  expect(app.texts()).not.toContain("Loading…");
  await app.waitUntil(() => !app.shows("id:history-refreshing"));
  app.dispose();
});

test("history top filter bar filters by branch scope, author, no-merges, and clears while sidebar stays focused on branch operations", async () => {
  const app = await open("./fixtures/HistoryStatesFixture.tsx", options);
  try {
    await app.press("id:dashboard-view-history");
    await app.waitFor("id:history-filter-bar");
    // Sidebar lists only real branches (no All branches row inside the sidebar tree).
    expect(app.shows("id:history-panel >> text:All branches")).toBe(false);
    expect(app.shows("id:history-filter-branch >> text:All branches")).toBe(true);

    // No merges toggle hides the merge commit from the commit list and shows match count + Clear button.
    await app.waitFor("id:history-commit-aaaaaaa");
    await app.press("id:history-filter-no-merges");
    await app.waitUntil(() => !app.shows("id:history-commit-aaaaaaa"));
    await app.waitFor("id:history-filter-count");
    await app.waitFor("id:history-filter-clear");
    expect(app.texts()).toContain("3/4");

    // Author filter supports search (by name or email) and narrows further.
    await app.press("id:history-filter-author");
    await app.waitFor("id:history-filter-author-search");
    await app.type("id:history-filter-author-search", "tyler");
    await app.waitFor("id:history-author-Tyler-Chan");
    expect(app.shows("id:history-author-Mira-Chen")).toBe(false);
    await app.press("id:history-author-Tyler-Chan");
    await app.waitFor("text:2/4");
    expect(app.shows("text:Show commit details and patch")).toBe(true);
    expect(app.shows("text:Group commits by lane")).toBe(false);

    // Branch filter popover switches scope and Clear resets all filters back to All branches.
    await app.press("id:history-filter-branch");
    await app.waitFor("id:history-scope-refs-heads-main");
    await app.press("id:history-scope-refs-heads-main");
    await app.waitFor("id:history-filter-branch >> text:main");
    await app.press("id:history-filter-clear");
    await app.waitFor("id:history-filter-branch >> text:All branches");
    await app.waitFor("id:history-commit-aaaaaaa");
    await app.waitFor("id:history-commit-bbbbbbb");
    expect(app.shows("id:history-filter-clear")).toBe(false);
  } finally { app.dispose(); }
});

test("fetch and pull report results and refresh remote state after failure", async () => {
  const app = await open("./fixtures/HistoryStatesFixture.tsx", options);
  await app.press("id:dashboard-view-history");
  await app.waitFor("id:history-fetch");
  await app.press("id:history-fetch");
  await app.waitUntil(() => app.texts().some(text => text.includes("Fetch complete")));
  expect(app.texts()).toContain("↑1 ↓2");
  await app.press("id:history-pull");
  await app.waitUntil(() => app.texts().some(text => text.includes("Cannot fast-forward divergent branches.")));
  expect(app.texts()).toContain("↑1 ↓3");
  await app.press("id:history-pull");
  await app.waitUntil(() => app.texts().some(text => text.includes("Pull complete")));
  expect(app.texts()).toContain("↑1 ↓0");
  app.dispose();
});

test("push reports rejection and success through global notifications", async () => {
  const app = await open("./fixtures/HistoryStatesFixture.tsx", options);
  await app.press("id:dashboard-view-history");
  await app.waitFor("id:history-push");
  await app.press("id:history-branch-refs-remotes-origin-main");
  await app.press("id:history-push");
  await app.waitUntil(() => app.texts().some(text => text.includes("Push failed")));
  expect(app.texts().some(text => text.includes("Remote rejected non-fast-forward push."))).toBe(true);
  await app.waitFor("label:Push current branch to upstream");
  await app.press("id:history-push");
  await app.waitUntil(() => app.texts().some(text => text.includes("Push complete")));
  app.dispose();
});

test("the history view renders branches, worktrees, commits and a patch", async () => {
  const app = await open("./fixtures/HistoryStatesFixture.tsx", options);
  await app.waitFor("id:dashboard");
  await app.press("id:dashboard-view-history");
  await app.waitFor("id:history-panel");
  await app.waitUntil(() => app.texts().some((text) => text === "Merge feature/history"));
  await app.waitUntil(() => app.texts().some((text) => text === "Initial commit"));
  expect(app.texts().some((text) => text === "main")).toBe(true);
  expect(app.texts().some((text) => text === "feature/history")).toBe(true);
  await app.waitFor("id:history-file-ui-git-HistoryPanel-panel-tsx");
  await app.press("text:Group commits by lane");
  await app.waitUntil(() => app.texts().some((text) => text.includes("fixture for ccccccc")));
  // Double-clicking a changed file opens its dedicated Commit Diff tab; single-clicking stays on History.
  await app.press("id:history-file-src-git-rs");
  expect(app.shows("id:editor-tab-commit-ccccccc-src-git-rs")).toBe(false);
  await app.press("id:history-file-src-git-rs");
  await app.waitFor("id:editor-tab-commit-ccccccc-src-git-rs");
  await app.waitUntil(() => app.texts().some((text) => text.includes("No text diff for this file")));
  await app.press("id:editor-tab-history");
  await app.waitFor("id:history-file-ui-git-HistoryPanel-panel-tsx");
  await app.press("id:history-file-ui-git-HistoryPanel-panel-tsx");
  await app.press("id:history-file-ui-git-HistoryPanel-panel-tsx");
  await app.waitUntil(() => app.texts().some((text) => text.includes("import { DataTable }")));
  // Toggle Changed files between default tree view and flat list view via settings.
  await app.press("id:editor-tab-history");
  expect(app.shows("id:history-file-view-toggle")).toBe(false);
  expect(app.texts()).toContain("panel.tsx");
  await app.press("id:fixture-changed-files-toggle");
  await app.press("id:history-file-src-git-rs");
  await app.press("id:history-file-src-git-rs");
  await app.waitUntil(() => app.texts().some((text) => text.includes("No text diff for this file")));
  await app.press("id:editor-tab-history");
  await app.press("id:fixture-changed-files-toggle");
  await app.press("id:history-file-ui-git-HistoryPanel-panel-tsx");
  await app.press("id:history-file-ui-git-HistoryPanel-panel-tsx");
  await app.waitUntil(() => app.texts().some((text) => text.includes("import { DataTable }")));
  await app.press("id:editor-tab-history");
  await app.waitFor("id:history-commit-inspector");
  await app.setViewport(700, 700);
  await app.waitUntil(() => !app.texts().some((text) => text === "Hash"));
  await app.setViewport(1600, 900);
  await app.waitUntil(() => app.texts().some((text) => text === "Hash"));
  expect(app.texts().some((text) => text === "Tyler Chan")).toBe(true);
  expect(app.texts().some((text) => text === "Hash")).toBe(true);

  // Worktrees live in the unified Worktree context bar when the repo has multiple worktrees,
  // and local branches held by a linked worktree show a tooltipped worktree indicator in the branch tree.
  await app.waitFor("id:history-branch-worktree-refs-heads-feature-history");
  await app.hover("id:history-branch-worktree-refs-heads-feature-history");
  await app.waitUntil(() => app.texts().includes("Checked out in worktree history"));
  await app.waitFor("id:worktree-context-trigger");
  await app.press("id:worktree-context-trigger");
  await app.waitFor("id:worktree-switcher-popover");
  await app.waitUntil(() => app.texts().some((text) => text === "feature/history"));
  await app.press("id:worktree-context-trigger");
  await app.waitFor("id:history-checkout");

  await app.press("id:history-new-branch");
  await app.waitFor("id:history-new-branch-name");
  await app.type("id:history-new-branch-name", "feature/new");
  await app.press("id:history-new-branch-checkout");
  await app.press("id:history-create-branch");
  await app.waitFor("id:history-branch-refs-heads-feature-new");
  expect(app.shows("id:history-new-branch-name")).toBe(false);
  await app.press("id:history-delete-branch");
  await app.waitFor("id:history-delete-branch-confirm");
  await app.press("id:history-delete-branch-confirm");
  await app.waitUntil(() => !app.shows("id:history-branch-refs-heads-feature-new"));

  await app.press("id:history-new-branch");
  await app.waitFor("id:history-new-branch-name");
  await app.type("id:history-new-branch-name", "feature/wt");
  await app.press("id:history-new-branch-checkout");
  await app.press("id:history-create-branch");
  await app.waitFor("id:history-branch-refs-heads-feature-wt");
  await app.press("id:history-branch-worktree");
  await app.waitFor("id:history-new-worktree-path");
  await app.press("id:history-create-worktree");
  await app.press("id:worktree-context-trigger");
  await app.waitFor("id:worktree-switcher-popover");
  await app.press("id:worktree-refresh");
  await app.waitUntil(() => app.texts().some((text) => text === "feature-wt"));
  await app.rightClick("id:worktree-switch-feature-wt");
  await app.chooseMenuItem("Remove worktree…");
  await app.waitFor("id:worktree-remove-confirm");
  await app.press("id:worktree-remove-confirm");
  await app.press("id:worktree-context-trigger");
  await app.waitUntil(() => !app.texts().some((text) => text === "feature-wt"));
  app.dispose();
});

test("history displays line stats, jumps changed files to Files, and exports single or multiple commits as patches", async () => {
  const app = await open("./fixtures/HistoryStatesFixture.tsx", options);
  await app.press("id:dashboard-view-history");
  await app.waitFor("id:history-commit-stats");
  expect(app.texts()).toContain("+5");
  expect(app.texts()).toContain("-2");
  expect(app.texts()).toContain("bin");

  // Single commit export from Commit Inspector
  await app.press("id:history-detail-export-patch");
  await app.waitUntil(() => app.texts().some((text) => text.includes("Patch exported") && text.includes("#aaaaaaa")));

  // Multi-commit selection via context menu "Add to selection" exports oldest-first
  await app.rightClick("id:history-commit-bbbbbbb");
  await app.chooseMenuItem("Add to selection");
  await app.waitFor("id:history-selection-bar");
  expect(app.texts()).toContain("2 commits selected");
  await app.press("id:history-selection-export");
  await app.waitUntil(() => app.texts().some((text) => text.includes("Exported 2 commits") && text.includes("#bbbbbbb,aaaaaaa")));
  await app.press("id:history-selection-copy");
  await app.waitUntil(() => app.texts().some((text) => text.includes("Patch copied")));
  await app.press("id:history-selection-clear");
  expect(app.shows("id:history-selection-bar")).toBe(false);

  // Jump from Commit Diff tab toolbar to Files
  await app.waitFor("id:history-file-ui-git-HistoryPanel-panel-tsx");
  await app.press("id:history-file-ui-git-HistoryPanel-panel-tsx");
  await app.press("id:history-file-ui-git-HistoryPanel-panel-tsx");
  await app.waitFor("id:commit-open-file");
  await app.press("id:commit-open-file");
  await app.waitUntil(() => app.texts().includes("files:ui/git/HistoryPanel/panel.tsx|ui,ui/git,ui/git/HistoryPanel"));
  app.dispose();
});

test("history branch rows omit redundant tooltips and commit-list tooltips dismiss on scroll", async () => {
  const app = await open("./fixtures/GitScaleFixture.tsx", {
    platform: "macos",
    width: 1200,
    height: 780,
    colorScheme: "dark",
  });
  try {
    const branchId = "id:history-branch-refs-remotes-origin-feature-history-rendering-and-large-repository-performance-keep-the-distinguishing-suffix-1";
    const redundantBranchTip = "refs/remotes/origin/feature/history-rendering-and-large-repository-performance/keep-the-distinguishing-suffix-1";

    await app.waitFor(branchId);
    await app.hover(branchId);
    await app.wait(650);
    expect(app.texts()).not.toContain(redundantBranchTip);

    // Meaningful tooltips inside the scrollable commit list (e.g. +1 hidden refs) open on hover and dismiss when scrolling.
    const extraRefsSelector = "id:history-commit-row-0000000 >> text:+1";
    const hiddenRefTip = "tag: release/2026.11.17-with-a-very-long-release-name";
    await app.waitFor(extraRefsSelector);
    await app.hover(extraRefsSelector);
    await app.waitUntil(() => app.texts().includes(hiddenRefTip));

    await app.scroll("id:history-commits", 300);
    await app.waitUntil(() => !app.texts().includes(hiddenRefTip));
    expect(app.texts()).not.toContain(hiddenRefTip);
  } finally {
    app.dispose();
  }
});

test("failed commit detail renders retry state instead of epoch timestamp and retries on button or re-click", async () => {
  const app = await open("./fixtures/HistoryStatesFixture.tsx", options);
  try {
    await app.press("id:dashboard-view-history");
    await app.waitFor("id:history-commit-ddddddd");
    await app.press("id:history-commit-ddddddd");
    await app.waitFor("id:history-detail-error");
    await app.waitFor("id:history-detail-retry");
    expect(app.texts()).toContain("Git query cancelled.");
    expect(app.texts().some((text) => text.startsWith("1970-01-01"))).toBe(false);
    expect(app.texts()).not.toContain("No changed paths reported.");

    // Retry button triggers a fresh fetch (fixture fails twice before succeeding).
    await app.press("id:history-detail-retry");
    await app.waitFor("id:history-detail-error");

    // Re-clicking the already-selected failed commit also retries and loads full details.
    await app.press("id:history-commit-ddddddd");
    await app.waitUntil(() => app.texts().some((text) => text.includes("fixture for ddddddd")));
    expect(app.shows("id:history-detail-error")).toBe(false);
    await app.waitFor("id:history-file-ui-git-HistoryPanel-panel-tsx");
  } finally {
    app.dispose();
  }
});

test("load more commits button stays completely inside the visible history pane bounds when scrolled to bottom", async () => {
  const app = await open("./fixtures/MultiRepositoryFixture.tsx", {
    platform: "macos",
    width: 1300,
    height: 800,
    colorScheme: "dark",
  });
  try {
    await app.waitFor("text:alpha commit 0");
    await app.scroll("id:history-commits", 10000);
    await app.waitFor("id:history-load-more");

    const checkVisible = () => {
      const pane = app.layout("id:history-tab-pane");
      const list = app.layout("id:history-commits");
      const button = app.layout("id:history-load-more");
      expect(pane).not.toBeNull();
      expect(list).not.toBeNull();
      expect(button).not.toBeNull();
      expect(list!.y + list!.height).toBeLessThanOrEqual(pane!.y + pane!.height + 0.5);
      expect(button!.y + button!.height).toBeLessThanOrEqual(pane!.y + pane!.height + 0.5);
      expect(button!.clipped).toBe(false);
    };

    checkVisible();

    // Also verify when the commit detail inspector is collapsed.
    await app.press("id:history-toggle-inspector");
    await app.scroll("id:history-commits", 10000);
    await app.waitFor("id:history-load-more");
    checkVisible();

    // Clicking Load more loads the next page of commits.
    await app.press("id:history-load-more");
    await app.scroll("id:history-commits", 400);
    await app.waitFor("text:alpha commit 200");
  } finally {
    app.dispose();
  }
});

test("merge commits default to combined merge view and allow switching to parent 1 or parent 2 diffs", async () => {
  const app = await open("./fixtures/HistoryStatesFixture.tsx", options);
  try {
    await app.press("id:dashboard-view-history");
    await app.waitFor("id:history-merge-parent-bar");
    await app.waitFor("id:history-merge-parent-0");
    await app.waitFor("id:history-merge-parent-1");
    await app.waitFor("id:history-merge-parent-2");
    await app.waitFor("id:history-file-ui-git-HistoryPanel-panel-tsx");

    // Switching to Parent 1 loads files changed relative to parent 1.
    await app.press("id:history-merge-parent-1");
    await app.waitFor("id:history-file-src-from-parent-1-ts");
    expect(app.shows("id:history-file-ui-git-HistoryPanel-panel-tsx")).toBe(false);

    // Switching to Parent 2 loads parent 2's diff and opens a parent-tagged Commit Diff tab.
    await app.press("id:history-merge-parent-2");
    await app.waitFor("id:history-file-src-from-parent-2-ts");
    await app.press("id:history-file-src-from-parent-2-ts");
    await app.press("id:history-file-src-from-parent-2-ts");
    await app.waitFor("id:commit-diff-parent-badge");
    expect(app.texts()).toContain("vs P2");

    // Selecting a non-merge commit hides the merge parent switcher and resets parent index.
    await app.press("id:editor-tab-history");
    await app.press("id:history-commit-ccccccc");
    await app.waitUntil(() => !app.shows("id:history-merge-parent-bar"));
    await app.press("id:history-commit-aaaaaaa");
    await app.waitFor("id:history-merge-parent-bar");
    await app.waitFor("id:history-file-ui-git-HistoryPanel-panel-tsx");
  } finally {
    app.dispose();
  }
});
