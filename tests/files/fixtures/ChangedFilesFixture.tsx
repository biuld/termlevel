import { mount, signal, View } from "nsh";
import { Button } from "nsh/base";
import { CommitChangedFiles } from "../../../ui/git/HistoryPanel";
import type { GitCommitDetail } from "../../../ui/git/git-types";
import { Type } from "../../../ui/shared/type";
import { createSettingsStore, parseSettingsSnapshot, serializeSettingsSnapshot } from "../../../ui/state";

const detail: GitCommitDetail = {
  commit: {
    oid: "1111111222222233333334444444555555566666",
    short: "1111111",
    parents: [],
    author: "Avery",
    email: "avery@example.com",
    timestamp: 1_763_500_800,
    refs: ["HEAD -> main"],
    subject: "Refactor billing service packages",
  },
  body: "",
  files: [
    {
      path: "src/main/java/com/example/enterprise/billing/service/UserService.java",
      status: "M",
      additions: 12,
      deletions: 3,
    },
    {
      path: "src/main/java/com/example/enterprise/billing/controller/UserController.java",
      status: "A",
      additions: 45,
      deletions: 0,
    },
    {
      path: "src/main/java/com/example/enterprise/billing/model/Invoice.java",
      oldPath: "src/main/java/com/example/enterprise/legacy/OldInvoice.java",
      status: "R",
      additions: 2,
      deletions: 1,
    },
  ],
  patch: "",
  truncated: false,
  error: null,
};

mount(() => {
  const settings = createSettingsStore();
  const mounted = signal(true);
  const selectedFile = signal<string | null>(detail.files[0].path);
  const openedDiff = signal("");
  const roundTripped = signal("");

  return <View testID="changed-files-fixture" class="absolute inset-0 flex-col bg-sidebar">
    <View class="h-10 shrink-0 flex-row items-center gap-2 border-b border-border px-2">
      <Button testID="toggle-view-mode" class="h-8 px-2" onPress={() => {
        settings.changedFilesView.update((mode) => mode === "tree" ? "list" : "tree");
      }}>Toggle view</Button>
      <Button testID="remount-browser" class="h-8 px-2" onPress={() => {
        mounted.set(false);
        const restored = parseSettingsSnapshot(serializeSettingsSnapshot(settings.snapshot()));
        roundTripped.set(restored?.changedFilesView ?? "missing");
        if (restored) settings.changedFilesView.set(restored.changedFilesView);
        mounted.set(true);
      }}>Remount</Button>
      <Type testID="view-mode-state" role="caption">{`mode:${settings.changedFilesView()}`}</Type>
      <Type testID="roundtrip-state" role="caption">{`restored:${roundTripped()}`}</Type>
    </View>
    <View class="shrink-0 flex-row items-center border-b border-border px-2 py-1">
      <Type testID="opened-diff-state" role="caption">{`diff:${openedDiff()}`}</Type>
    </View>
    <View class="min-h-0 w-[300px] flex-1">
      <If when={mounted()}>
        <CommitChangedFiles
          detail={() => detail}
          selectedFile={selectedFile}
          commitStats={() => ({ additions: 59, deletions: 4 })}
          viewMode={settings.changedFilesView}
          onSelectFile={(path) => selectedFile.set(path)}
          onOpenDiff={(path) => openedDiff.set(path)} />
      </If>
    </View>
  </View>;
});
