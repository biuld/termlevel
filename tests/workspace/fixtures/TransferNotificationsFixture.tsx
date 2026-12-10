import { computed, mount, signal, Text, View, type ViewRef } from "nsh";
import type { Notice, TransferTaskSnapshot } from "termlevel/native";
import { NotificationBell } from "../../../ui/notifications/chrome";
import { NotificationPanel } from "../../../ui/notifications/NotificationPanel";
import type { NotificationCenter } from "../../../ui/notifications/notifications";
import { isTransferActive, transferProgressRatio, type TransferStore } from "../../../ui/transfers";

const initialTasks: TransferTaskSnapshot[] = [
  {
    id: "xfer-1",
    direction: "upload",
    kind: "workspace",
    hostId: "host-prod",
    label: "assets + 2 more",
    targetLabel: "public/images",
    status: "running",
    filesTotal: 3,
    filesDone: 1,
    filesSkipped: 0,
    bytesTotal: 10 * 1024 * 1024,
    bytesDone: 5 * 1024 * 1024,
    bytesPerSec: 2 * 1024 * 1024,
    currentFile: "hero.png",
    error: null,
    localRevealPath: null,
    stagedRemotePaths: [],
    pendingPrompt: null,
    canRetry: true,
    createdAt: 1_763_500_900_000,
  },
  {
    id: "xfer-2",
    direction: "download",
    kind: "workspace",
    hostId: "host-prod",
    label: "backup.tar.gz",
    targetLabel: "Downloads",
    status: "completed",
    filesTotal: 1,
    filesDone: 1,
    filesSkipped: 0,
    bytesTotal: 4 * 1024 * 1024,
    bytesDone: 4 * 1024 * 1024,
    bytesPerSec: 0,
    currentFile: null,
    error: null,
    localRevealPath: "/Users/test/Downloads/backup.tar.gz",
    stagedRemotePaths: [],
    pendingPrompt: null,
    canRetry: true,
    createdAt: 1_763_500_850_000,
  },
  {
    id: "xfer-3",
    direction: "upload",
    kind: "workspace",
    hostId: "host-prod",
    label: "broken.bin",
    targetLabel: "dist",
    status: "failed",
    filesTotal: 1,
    filesDone: 0,
    filesSkipped: 0,
    bytesTotal: 2048,
    bytesDone: 1024,
    bytesPerSec: 0,
    currentFile: null,
    error: "Connection reset by peer",
    localRevealPath: null,
    stagedRemotePaths: [],
    pendingPrompt: null,
    canRetry: true,
    createdAt: 1_763_500_820_000,
  },
];

const initialNotices: Notice[] = [
  {
    id: "app-info",
    source: "app",
    level: "info",
    sessionId: null,
    title: "Workspace synced",
    body: "All remote sessions reattached.",
    createdAt: 1_763_500_800_000,
    unread: false,
    count: 1,
    program: null,
    git: null,
    sourceTitle: "",
  },
];

mount(() => {
  const tasks = signal<TransferTaskSnapshot[]>(initialTasks);
  const entries = signal<Notice[]>(initialNotices);
  const open = signal(false);
  const unseen = signal(1);
  const lastAction = signal("");
  const anchor = signal<ViewRef | null>(null);

  const transfers: TransferStore = {
    tasks,
    activeCount: computed(() => tasks().filter((t) => isTransferActive(t.status)).length),
    finishedCount: computed(() => tasks().filter((t) => !isTransferActive(t.status)).length),
    unseenCount: unseen,
    aggregateProgress: computed(() => {
      const active = tasks().filter((t) => isTransferActive(t.status));
      if (active.length === 0) return null;
      return active.reduce((sum, t) => sum + transferProgressRatio(t), 0) / active.length;
    }),
    pendingPromptTask: computed(() => null),
    markSeen: () => unseen.set(0),
    cancel: (id) => {
      lastAction.set(`cancel:${id}`);
      tasks.update((all) => all.map((t) => t.id === id ? { ...t, status: "cancelled", bytesPerSec: 0 } : t));
    },
    retry: (id) => { lastAction.set(`retry:${id}`); },
    dismiss: (id) => {
      lastAction.set(`dismiss:${id}`);
      tasks.update((all) => all.filter((t) => t.id !== id || isTransferActive(t.status)));
    },
    clearFinished: () => {
      tasks.update((all) => all.filter((t) => isTransferActive(t.status)));
    },
    resolvePrompt: () => {},
    revealLocal: (path) => { lastAction.set(`reveal:${path}`); },
  };

  const notifications = {
    entries,
    unread: computed(() => entries().filter((e) => e.unread).length),
    toast: signal(null),
    dismissToast: () => {},
    showToast: () => {},
    refresh: () => {},
    seedHost: () => {},
    unseedHost: () => {},
    read: () => {},
    clear: () => entries.set([]),
    dismiss: (id: string) => entries.update((all) => all.filter((e) => e.id !== id)),
    report: () => {},
    requestSystemPermission: async () => "unavailable" as const,
    closeSystemNotifications: () => {},
    publish: () => {},
  } as unknown as NotificationCenter;

  return <View class="flex-1 bg-background p-4">
    <View class="flex-row items-center justify-end gap-2">
      <Text testID="last-action">{lastAction()}</Text>
      <NotificationBell
        notifications={notifications}
        transfers={transfers}
        open={open}
        anchorRef={(ref) => anchor.set(ref ?? null)}
        onToggle={() => {
          open.update((v) => !v);
          if (open()) transfers.markSeen();
        }}
      />
    </View>
    <If when={open() && anchor() !== null}>
      <NotificationPanel
        anchor={anchor()!}
        windowHeight={720}
        windowWidth={1000}
        entries={entries()}
        transfers={transfers}
        hostLabel={(hid) => hid === "host-prod" ? "prod-box" : hid}
        close={() => open.set(false)}
        clear={() => entries.set([])}
        dismiss={(id) => entries.update((all) => all.filter((e) => e.id !== id))}
        sessionTitle={() => undefined}
        sessionDetail={() => ""}
        select={() => {}}
      />
    </If>
  </View>;
});
