import type { SearchActionItem } from "../../search/types";
import type { SettingsStore } from "../../state";
import type { Workspace } from "../../workspace/state";

/** Builds Git and Diff action items for Search Everywhere's `Actions` catalog. */
export function buildGitCommandActions(input: {
  store: Workspace;
  settings: SettingsStore;
  inEditor: boolean;
  inHome: boolean;
  groupId: string | null;
}): SearchActionItem[] {
  const { store, settings, inEditor, inHome, groupId } = input;
  const items: SearchActionItem[] = [];

  if (inEditor && !inHome) {
    items.push(
      {
        id: "git-next-change",
        title: "Next Git Change in File",
        category: "Git",
        detail: "Jump to the next uncommitted hunk in the active file",
        keywords: ["hunk", "diff", "next", "change"],
        shortcut: "⌥F5",
        icon: "down",
        run: () => { store.editorActions.stepGitChange?.(1); },
      },
      {
        id: "git-prev-change",
        title: "Previous Git Change in File",
        category: "Git",
        detail: "Jump to the previous uncommitted hunk in the active file",
        keywords: ["hunk", "diff", "previous", "change"],
        shortcut: "⇧⌥F5",
        icon: "up",
        run: () => { store.editorActions.stepGitChange?.(-1); },
      },
    );
  }

  if (!inHome && groupId) {
    items.push(
      {
        id: "git-open-commit",
        title: "Commit Git Changes…",
        category: "Git",
        detail: `Open Changes & Commit panel in ${store.groupTitle(groupId)}`,
        keywords: ["git", "commit", "amend", "stage", "unstage", "changes"],
        icon: "gitCommit",
        run: () => { store.openGitView("changes", groupId); },
      },
      {
        id: "git-rescan",
        title: "Refresh Git Status & History",
        category: "Git",
        detail: `Refresh Git views in ${store.groupTitle(groupId)}`,
        keywords: ["git", "refresh", "rescan", "status"],
        icon: "refresh",
        run: () => {
          store.openGitView("changes", groupId);
          void store.editorActions.refresh?.();
        },
      },
    );
  }

  const inlineBlame = settings.editorGitInlineBlame();
  const codeLens = settings.editorGitCodeLens();
  const heatmap = settings.editorGitHeatmap();
  const diffLayout = settings.diffLayout();
  const ignoreWs = settings.diffIgnoreWhitespace();

  items.push(
    {
      id: "toggle-git-inline-blame",
      title: "Toggle Inline Git Blame",
      category: "Git",
      detail: "Show or hide end-of-line Git blame on the active cursor line",
      keywords: ["blame", "annotate", "inline", "author"],
      icon: "gitCommit",
      stateLabel: inlineBlame ? "On" : "Off",
      run: () => settings.editorGitInlineBlame.set(!inlineBlame),
    },
    {
      id: "toggle-git-codelens",
      title: "Toggle Git CodeLens",
      category: "Git",
      detail: "Show or hide recent author and commit counts above symbols",
      keywords: ["blame", "codelens", "symbols"],
      icon: "gitCommit",
      stateLabel: codeLens ? "On" : "Off",
      run: () => settings.editorGitCodeLens.set(!codeLens),
    },
    {
      id: "toggle-git-heatmap",
      title: "Toggle Git Blame Heatmap",
      category: "Git",
      detail: "Color editor gutter lines by commit age",
      keywords: ["blame", "heatmap", "age", "annotate"],
      icon: "gitCommit",
      stateLabel: heatmap ? "On" : "Off",
      run: () => settings.editorGitHeatmap.set(!heatmap),
    },
    {
      id: "toggle-diff-layout",
      title: diffLayout === "split" ? "Switch Diff to Unified Layout" : "Switch Diff to Side-by-Side Layout",
      category: "Git",
      detail: "Toggle working-tree and commit DiffView layout",
      keywords: ["diff", "split", "unified", "side by side"],
      icon: "diffUnified",
      stateLabel: diffLayout === "split" ? "Side by side" : "Unified",
      run: () => settings.diffLayout.set(diffLayout === "split" ? "unified" : "split"),
    },
    {
      id: "toggle-diff-ignore-ws",
      title: "Toggle Ignore Whitespace in Diff",
      category: "Git",
      detail: "Ignore whitespace-only line changes in diffs and blame",
      keywords: ["diff", "whitespace", "spaces"],
      icon: "diffUnified",
      stateLabel: ignoreWs ? "On" : "Off",
      run: () => settings.diffIgnoreWhitespace.set(!ignoreWs),
    },
  );

  return items;
}
