import { expect, open, test } from "nsh/test";

test("Changes supports IDEA-style file & hunk stage/unstage, rollback confirmation, and commit/amend", async () => {
  const app = await open("./fixtures/GitCommitWorkflowFixture.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    colorScheme: "dark",
  });
  try {
    await app.waitFor("id:changes-sidebar");
    await app.waitFor("id:changes-staging-bar");
    await app.waitFor("id:changes-commit-panel");
    await app.waitFor("id:change-file-README-md");
    await app.waitFor("id:change-file-notes-txt");
    await app.waitFor("id:change-file-src-app-ts");
    expect(app.texts().some((t) => t.includes("Staged 1 / 3"))).toBe(true);

    // One-click row checkbox stages README.md (1 -> 2 staged), Unstage All resets to 0 staged, Stage All stages all 3.
    await app.press("id:change-stage-file-README-md");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Staged 2 / 3")));
    await app.press("id:changes-unstage-all");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Staged 0 / 3")));
    await app.press("id:changes-stage-all");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Staged 3 / 3")));
    await app.press("id:changes-unstage-all");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Staged 0 / 3")));

    // Diff tab exposes per-hunk Stage and Rollback actions when full texts are available.
    await app.press("id:change-file-README-md");
    await app.waitFor("id:editor-tab-diff-README-md");
    await app.waitFor("id:diff-hunk-stage-0");
    await app.waitFor("id:diff-hunk-rollback-0");
    await app.press("id:diff-hunk-stage-0");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Staged 1 / 3")));

    // Destructive Rollback / Delete Untracked requires explicit dialog confirmation.
    await app.rightClick("id:change-file-notes-txt");
    await app.chooseMenuItem("Delete Untracked File…");
    await app.waitFor("id:git-discard-dialog");
    await app.press("id:git-discard-confirm");
    await app.waitUntil(() => !app.shows("id:change-file-notes-txt"));
    expect(app.texts().some((t) => t.includes("Staged 1 / 2"))).toBe(true);

    // Toggling Amend prefills HEAD commit subject + body; toggling off and editing commits staged README.md.
    await app.press("id:changes-commit-amend");
    await app.waitUntil(() => (app.value("id:changes-commit-input") ?? "").includes("Initial workflow commit"));
    expect(app.value("id:changes-commit-input")).toContain("Detailed body line.");
    await app.press("id:changes-commit-amend");

    // Commit staged changes (`README.md`), leaving unstaged `src/app.ts` in Changes and adding the commit to History.
    await app.press("id:changes-commit-submit");
    await app.waitUntil(() => !app.shows("id:change-file-README-md"));
    expect(app.shows("id:change-file-src-app-ts")).toBe(true);

    // Switch to History and verify the new commit appears at HEAD.
    await app.press("id:editor-mode-history");
    await app.waitFor("id:history-commit-2222222");

    // Create a tag, rename `feature` -> `feature-next`, and exercise Smart Checkout while `src/app.ts` is dirty.
    await app.waitFor("id:history-new-tag");
    await app.press("id:history-new-tag");
    await app.waitFor("id:history-tag-dialog");
    await app.type("id:history-new-tag-name", "v1.0.0");
    await app.press("id:history-create-tag");
    await app.waitFor("id:history-branch-refs-tags-v1-0-0");

    await app.rightClick("id:history-branch-refs-heads-feature");
    await app.chooseMenuItem("Rename feature…");
    await app.waitFor("id:history-rename-dialog");
    await app.type("id:history-rename-branch-name", "-next");
    await app.press("id:history-rename-branch-confirm");
    await app.waitFor("id:history-branch-refs-heads-feature-next");

    await app.rightClick("id:history-branch-refs-heads-feature-next");
    await app.chooseMenuItem("Checkout feature-next");
    await app.waitFor("id:history-smart-checkout-dialog");
    await app.press("id:history-smart-checkout-confirm");
    await app.waitUntil(() => app.shows("id:editor-status-branch >> text:feature-next"));

    // Revert the latest commit from the History commit context menu, then trigger a conflicting cherry-pick and abort it in Changes.
    await app.rightClick("id:history-commit-2222222");
    await app.chooseMenuItem("Revert commit (2222222)");
    await app.waitFor("id:history-commit-9999999");

    await app.rightClick("id:history-commit-1111111");
    await app.chooseMenuItem("Cherry-pick commit (1111111)");
    await app.press("id:editor-mode-changes");
    await app.waitFor("id:git-operation-banner");
    await app.waitFor("id:git-operation-abort");
    await app.press("id:git-operation-abort");
    await app.waitUntil(() => !app.shows("id:git-operation-banner"));

    // Stash remaining working-tree changes (`src/app.ts`) and pop them back from StashPopover.
    await app.waitFor("id:changes-stash-trigger");
    await app.press("id:changes-stash-trigger");
    await app.waitFor("id:changes-stash-popover");
    await app.type("id:changes-stash-message", "wip app");
    await app.press("id:changes-stash-push");
    await app.waitFor("id:stash-row-0");
    await app.waitUntil(() => !app.shows("id:change-file-src-app-ts"));
    await app.press("id:stash-pop-0");
    await app.waitFor("id:change-file-src-app-ts");
  } finally {
    app.dispose();
  }
});
