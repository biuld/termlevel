import { signal, View } from "nsh";
import type { HistoryProps } from "../../../ui/git/HistoryPanel/common";
import { createHistoryController, HistorySidebar } from "../../../ui/files/workspace/HistorySidebar";
import { HistoryTabPane, HistoryTabToolbar } from "../../../ui/files/workspace/HistoryTabPane";

/**
 * Minimal test host that mounts the real production HistorySidebar,
 * HistoryTabToolbar, and HistoryTabPane directly for isolated History tests
 * that drive custom `root` or `refreshTick` signals.
 */
export function HistoryTestHost(props: HistoryProps) {
  const controller = createHistoryController(props);
  const inspectorOpen = signal(true);
  const inspectorWidth = signal(310);

  return <View class="min-h-0 flex-1 flex-row">
    <View class="h-full min-h-0 w-[260px] shrink-0 flex-col border-r border-border bg-sidebar">
      <HistorySidebar
        workspace={props.workspace}
        history={() => controller}
        preview={props.preview}
        onOpenHistoryTab={() => {}} />
    </View>
    <View class="h-full min-h-0 min-w-0 flex-1 flex-col">
      <View class="h-(--height-toolbar) shrink-0 flex-row items-center justify-end gap-1 border-b border-border bg-editor-tab-bar px-2">
        <HistoryTabToolbar
          history={() => controller}
          preview={props.preview}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => inspectorOpen.update((open) => !open)} />
      </View>
      <HistoryTabPane
        history={() => controller}
        preview={props.preview}
        inspectorOpen={inspectorOpen}
        inspectorWidth={inspectorWidth}
        onInspectorWidth={(width) => inspectorWidth.set(width)}
        onCloseInspector={() => inspectorOpen.set(false)}
        onInspectFileDiff={() => {}} />
    </View>
  </View>;
}
