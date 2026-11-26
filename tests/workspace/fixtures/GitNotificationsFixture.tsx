import { mount, signal, Text, View, type ViewRef } from "nsh";
import type { Notice } from "termlevel/native";
import { NotificationPanel } from "../../../ui/notifications/NotificationPanel";

const initial: Notice[] = [
  {
    id: "git-pull",
    source: "git",
    level: "success",
    sessionId: null,
    title: "Pull complete",
    body: "",
    createdAt: 1_763_500_800_000,
    unread: true,
    count: 1,
    program: null,
    git: { action: "pull", groupId: "group-termlevel", repo: "termlevel", branch: "master" },
    sourceTitle: "",
  },
  {
    id: "git-push",
    source: "git",
    level: "error",
    sessionId: null,
    title: "Push failed",
    body: "Remote rejected non-fast-forward push.",
    createdAt: 1_763_500_700_000,
    unread: false,
    count: 1,
    program: null,
    git: { action: "push", groupId: "group-deleted", repo: "archive", branch: "main" },
    sourceTitle: "",
  },
  {
    id: "app-warn",
    source: "app",
    level: "warning",
    sessionId: null,
    title: "Folder unavailable",
    body: "The path no longer exists.",
    createdAt: 1_763_500_600_000,
    unread: false,
    count: 1,
    program: null,
    git: null,
    sourceTitle: "",
  },
];

mount(() => {
  const entries = signal<Notice[]>(initial);
  const openedGit = signal("");
  const anchor = signal<ViewRef | null>(null);
  return <View class="flex-1 bg-background">
    <View ref={ref => anchor.set(ref)} class="h-10 w-10" />
    <Text testID="opened-git">{openedGit()}</Text>
    <If when={anchor() !== null}>
      <NotificationPanel
        anchor={anchor()!}
        windowHeight={720}
        windowWidth={1000}
        entries={entries()}
        close={() => {}}
        clear={() => entries.set([])}
        dismiss={id => entries.update(all => all.filter(entry => entry.id !== id))}
        sessionTitle={() => undefined}
        sessionDetail={() => ""}
        select={() => {}}
        groupOpen={id => id === "group-termlevel"}
        openGit={id => openedGit.set(id)}
      />
    </If>
  </View>;
});
