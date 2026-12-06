import { View } from "nsh";
import { SegmentedControl, SwitchRow } from "../shared/controls";
import { Type } from "../shared/type";
import type { ChangedFilesView, DiffLayout, EditorAutoSave, EditorTabSize, SettingsStore } from "../state";

const diffLayoutOptions: readonly { value: DiffLayout; label: string; testID: string; accessibilityLabel: string }[] = [
  { value: "unified", label: "Unified", testID: "setting-diff-layout-unified", accessibilityLabel: "Unified diff layout" },
  { value: "split", label: "Side by side", testID: "setting-diff-layout-split", accessibilityLabel: "Side-by-side diff layout" },
];

const changedFilesViewOptions: readonly { value: ChangedFilesView; label: string; testID: string; accessibilityLabel: string }[] = [
  { value: "tree", label: "Tree", testID: "setting-changed-files-tree", accessibilityLabel: "Show commit changed files as a tree" },
  { value: "list", label: "Flat list", testID: "setting-changed-files-list", accessibilityLabel: "Show commit changed files as a flat list" },
];

type TabSizeChoice = "auto" | "2" | "4" | "8";

const tabSizeOptions: readonly { value: TabSizeChoice; label: string; testID: string; accessibilityLabel: string }[] = [
  { value: "auto", label: "Auto", testID: "setting-editor-tab-size-auto", accessibilityLabel: "Language default tab size" },
  { value: "2", label: "2", testID: "setting-editor-tab-size-2", accessibilityLabel: "2 spaces tab size" },
  { value: "4", label: "4", testID: "setting-editor-tab-size-4", accessibilityLabel: "4 spaces tab size" },
  { value: "8", label: "8", testID: "setting-editor-tab-size-8", accessibilityLabel: "8 spaces tab size" },
];

const autoSaveOptions: readonly { value: EditorAutoSave; label: string; testID: string; accessibilityLabel: string }[] = [
  { value: "off", label: "Off", testID: "setting-editor-autosave-off", accessibilityLabel: "Manual save only" },
  { value: "afterDelay", label: "After delay", testID: "setting-editor-autosave-delay", accessibilityLabel: "Auto save after a short typing pause" },
  { value: "onFocusChange", label: "On focus change", testID: "setting-editor-autosave-focus", accessibilityLabel: "Auto save when leaving the editor or switching tabs" },
];

function tabSizeToChoice(size: EditorTabSize): TabSizeChoice {
  return size === null ? "auto" : String(size) as TabSizeChoice;
}

function choiceToTabSize(choice: TabSizeChoice): EditorTabSize {
  if (choice === "2") return 2;
  if (choice === "4") return 4;
  if (choice === "8") return 8;
  return null;
}

/** Editor settings: Files tree behavior, source editor display, and Git diff preferences. */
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
        label="Auto-focus active file"
        detail="Automatically expand folders and center the active editor tab in the Files tree."
        testID="setting-auto-focus-active-file"
        checked={s.autoFocusActiveFile()}
        onChange={(checked) => s.autoFocusActiveFile.set(checked)} />
    </View>

    <View class="h-px bg-sidebar-border" />

    <View class="gap-3">
      <Type role="label" tone="muted-foreground">Source Editor</Type>
      <SwitchRow
        label="Word wrap"
        detail="Wrap long lines at the editor viewport width instead of scrolling horizontally."
        testID="setting-editor-soft-wrap"
        checked={s.editorSoftWrap()}
        onChange={(checked) => s.editorSoftWrap.set(checked)} />
      <SwitchRow
        label="Show whitespace"
        detail="Display subtle markers for spaces and tabs in the source editor."
        testID="setting-editor-show-whitespaces"
        checked={s.editorShowWhitespaces()}
        onChange={(checked) => s.editorShowWhitespaces.set(checked)} />
      <View class="gap-1.5">
        <Type role="body">Tab size</Type>
        <Type role="caption">Columns per indentation level; Auto follows the file language.</Type>
        <SegmentedControl options={tabSizeOptions} value={tabSizeToChoice(s.editorTabSize())}
          onChange={(choice) => s.editorTabSize.set(choiceToTabSize(choice))} />
      </View>
      <View class="gap-1.5">
        <Type role="body">Auto save</Type>
        <Type role="caption">Automatically save edited files without pressing Save; files with disk conflicts are skipped.</Type>
        <SegmentedControl options={autoSaveOptions} value={s.editorAutoSave()}
          onChange={(mode) => s.editorAutoSave.set(mode)} />
      </View>
      <SwitchRow
        label="Trim trailing whitespace"
        detail="Remove trailing spaces and tabs from every line when saving."
        testID="setting-editor-trim-trailing-whitespace"
        checked={s.editorTrimTrailingWhitespace()}
        onChange={(checked) => s.editorTrimTrailingWhitespace.set(checked)} />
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
      <SwitchRow
        label="Ignore whitespace"
        detail="Treat lines that differ only in spaces or tabs as unchanged in diffs."
        testID="setting-diff-ignore-whitespace"
        checked={s.diffIgnoreWhitespace()}
        onChange={(checked) => s.diffIgnoreWhitespace.set(checked)} />
      <View class="gap-1.5">
        <Type role="body">Commit changed files</Type>
        <Type role="caption">Choose how changed files are listed in the Git History commit inspector.</Type>
        <SegmentedControl options={changedFilesViewOptions} value={s.changedFilesView()}
          onChange={(view) => s.changedFilesView.set(view)} />
      </View>
      <SwitchRow
        label="Git CodeLens"
        detail="Show recent author and commit counts above files and symbol declarations."
        testID="setting-editor-git-codelens"
        checked={s.editorGitCodeLens()}
        onChange={(checked) => s.editorGitCodeLens.set(checked)} />
      <SwitchRow
        label="Blame in status bar"
        detail="Display the active line's commit author and age in the editor status bar."
        testID="setting-editor-git-blame-statusbar"
        checked={s.editorGitBlameStatusBar()}
        onChange={(checked) => s.editorGitBlameStatusBar.set(checked)} />
      <SwitchRow
        label="Blame hover card"
        detail="Show commit details when resting the pointer over a tracked source line."
        testID="setting-editor-git-blame-hover"
        checked={s.editorGitBlameHover()}
        onChange={(checked) => s.editorGitBlameHover.set(checked)} />
      <SwitchRow
        label="Blame heatmap"
        detail="Color gutter lines by commit age and tint lines sharing the active line's commit."
        testID="setting-editor-git-heatmap"
        checked={s.editorGitHeatmap()}
        onChange={(checked) => s.editorGitHeatmap.set(checked)} />
    </View>
  </View>;
}
