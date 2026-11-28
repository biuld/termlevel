import { View } from "nsh";
import { SegmentedControl, SwitchRow } from "../shared/controls";
import { Type } from "../shared/type";
import type { ChangedFilesView, DiffLayout, SettingsStore } from "../state";

const diffLayoutOptions: readonly { value: DiffLayout; label: string; testID: string; accessibilityLabel: string }[] = [
  { value: "unified", label: "Unified", testID: "setting-diff-layout-unified", accessibilityLabel: "Unified diff layout" },
  { value: "split", label: "Side by side", testID: "setting-diff-layout-split", accessibilityLabel: "Side-by-side diff layout" },
];

const changedFilesViewOptions: readonly { value: ChangedFilesView; label: string; testID: string; accessibilityLabel: string }[] = [
  { value: "tree", label: "Tree", testID: "setting-changed-files-tree", accessibilityLabel: "Show commit changed files as a tree" },
  { value: "list", label: "Flat list", testID: "setting-changed-files-list", accessibilityLabel: "Show commit changed files as a flat list" },
];

/** Editor settings: Files tree behavior and Git diff / commit inspector preferences. */
export function EditorSettings(props: { settings: SettingsStore }) {
  const s = props.settings;

  return <View class="gap-4">
    <View class="gap-3">
      <Type role="label" tone="muted-foreground">Files</Type>
      <SwitchRow
        label="Show hidden files"
        detail="Display dotfiles and hidden folders in the Files tree."
        testID="setting-show-hidden-files"
        checked={s.showHiddenFiles()}
        onChange={(checked) => s.showHiddenFiles.set(checked)} />
      <SwitchRow
        label="Auto-reveal active file"
        detail="Automatically expand folders and scroll the Files tree to the active editor tab."
        testID="setting-auto-reveal-active-file"
        checked={s.autoRevealActiveFile()}
        onChange={(checked) => s.autoRevealActiveFile.set(checked)} />
    </View>

    <View class="h-px bg-sidebar-border" />

    <View class="gap-3">
      <Type role="label" tone="muted-foreground">Git &amp; Diff</Type>
      <View class="gap-1.5">
        <Type role="body">Diff layout</Type>
        <Type role="caption">Choose how working-tree and commit diffs are displayed.</Type>
        <SegmentedControl options={diffLayoutOptions} value={s.diffLayout()}
          onChange={(layout) => s.diffLayout.set(layout)} />
      </View>
      <View class="gap-1.5">
        <Type role="body">Commit changed files</Type>
        <Type role="caption">Choose how changed files are listed in the Git History commit inspector.</Type>
        <SegmentedControl options={changedFilesViewOptions} value={s.changedFilesView()}
          onChange={(view) => s.changedFilesView.set(view)} />
      </View>
    </View>
  </View>;
}
