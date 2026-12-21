import { signal, token, View } from "nsh";
import { Button } from "nsh/base";
import type { Notice } from "termlevel/native";
import { Icon, type IconName } from "../shared/icons";
import { IconButton } from "../shared/controls";
import { programAppName, programNoticeCategory, programNoticeFallback } from "../shared/notify";
import { Type } from "../shared/type";

/** Bounded text previews never discard the full history payload. */
function excerpt(text: string, limit: number) {
  const firstLines = text.split("\n").slice(0, 3).join("\n");
  const value = Array.from(firstLines).slice(0, limit).join("");
  return value === text ? value : `${value.trimEnd()}…`;
}

export function NotificationRow(props: {
  entry: Notice;
  hostLabel?: string;
  sourceTitle?: string;
  /** False after the source session has been closed. The remembered title still shows. */
  sourceOpen?: boolean;
  dismiss: () => void;
  select: () => void;
}) {
  const expanded = signal(false);
  const program = () => props.entry.program;
  const git = () => props.entry.git;
  const category = () => {
    if (program()) return programNoticeCategory(props.entry.level, program()?.kind);
    if (props.entry.level === "error") return "Error";
    if (props.entry.level === "success") return "Success";
    return props.entry.level === "warning" ? "Warning" : "Notification";
  };
  const icon = (): IconName => {
    if (props.entry.level === "error") return "xCircle";
    if (git()) {
      switch (git()?.action) {
        case "fetch": return "gitFetch";
        case "pull": return "gitPull";
        case "push": return "gitPush";
        default: return "check";
      }
    }
    if (props.entry.level === "success") return "check";
    if (program()) {
      switch (program()?.kind) {
        case "permission": return "shield";
        case "question": return "question";
        case "auth": return "lock";
        default: return "alert";
      }
    }
    return props.entry.level === "warning" ? "alert" : "info";
  };
  const tone = () => props.entry.level === "error" ? "destructive"
    : props.entry.level === "success" ? "notification-success"
    : props.entry.level === "warning" ? "notification-warning" : "notification-info";
  const tint = () => props.entry.level === "error" ? "bg-notification-error-muted"
    : props.entry.level === "success" ? "bg-notification-success-muted"
    : props.entry.level === "warning" ? "bg-notification-warning-muted" : "bg-notification-info-muted";
  // Program-supplied content leads; the generated event heading is metadata.
  // For ordinary notices too, the actual message leads and the event title
  // stays as context. The host's empty-title placeholder adds no information.
  const directTitle = () => props.entry.source === "git"
    || (props.entry.source === "app" && (props.entry.level === "info" || props.entry.level === "success"));
  const programApp = () => programAppName(program()?.app);
  const headline = () => directTitle() ? props.entry.title
    : program()
      ? program()?.message || program()?.title || programNoticeFallback(props.entry.level, program()?.kind, program()?.app)
      : props.entry.body || props.entry.title;
  const body = () => directTitle() ? props.entry.body
    : program() ? (program()?.message && program()?.title && program()?.title !== headline() ? program()!.title! : "")
    : props.entry.body && props.entry.title !== "Terminal notification" && props.entry.title !== headline() ? props.entry.title : "";
  const canExpand = () => excerpt(headline(), 100) !== headline() || excerpt(body(), 160) !== body();
  const origin = () => {
    const base = props.entry.source === "git" ? "Git"
      : [props.entry.source === "app" ? "Termlevel" : "Terminal", programApp()].filter(Boolean).join(" · ");
    return props.hostLabel ? `${props.hostLabel} · ${base}` : base;
  };
  const actionTitle = () => program()
    ? [category(), props.sourceTitle || props.entry.sourceTitle || "Terminal"].filter(Boolean).join(" · ")
    : props.entry.title;
  const hasSource = () => props.entry.sessionId != null || git() != null;
  const hasFooter = () => hasSource() || canExpand();
  const sourceLabel = () => {
    if (git()) return props.sourceOpen ? props.sourceTitle ?? "Git" : props.sourceTitle ? `${props.sourceTitle} · Closed` : "Group closed";
    return props.sourceOpen ? props.sourceTitle ?? "Terminal" : props.sourceTitle ? `${props.sourceTitle} · Closed` : "Terminal closed";
  };
  return <View class="flex-row items-start gap-3 px-3 py-3">
    <View testID={`notification-icon-${props.entry.id}`} accessibilityLabel={category()} role="image"
      class={`mt-0.5 shrink-0 items-center justify-center rounded-(--radius-dialog) ${tint()}`}
      style={{ width: token("size-notification-icon"), height: token("size-notification-icon") }}>
      <Icon name={icon()} size={18} color={token(tone())} />
    </View>
    <View class="min-w-0 flex-1 gap-1 overflow-hidden">
      <View class="min-w-0 flex-row items-center gap-2">
        <Type role="caption" class="min-w-0 flex-1" lines={1}>{origin()} · {category()}</Type>
        <If when={props.entry.count > 1}>
          <View class="rounded-full bg-muted px-1.5"><Type role="caption">×{props.entry.count}</Type></View>
        </If>
        <Type role="caption" tone="subtle-foreground">{new Date(props.entry.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</Type>
        <If when={!hasFooter()}>
          <IconButton icon="close" label={`Dismiss ${actionTitle()} notification`} testID={`dismiss-${props.entry.id}`} onPress={props.dismiss} />
        </If>
      </View>
      <Type testID={`notification-content-${props.entry.id}`} role="body" class={`min-w-0 ${expanded() && excerpt(headline(), 100) !== headline() ? "" : "font-semibold"}`} tone="popover-foreground">
        {expanded() ? headline() : excerpt(headline(), 100)}
      </Type>
      <If when={!!body()}><Type role="body" class="min-w-0" tone={props.entry.source === "git" ? "muted-foreground" : "popover-foreground"}>{expanded() ? body() : excerpt(body(), 160)}</Type></If>
      <If when={hasFooter()}>
        <View class="mt-1 min-w-0 flex-row items-center gap-1">
          <If when={hasSource()}>
            <Button testID={`source-${props.entry.id}`} accessibilityLabel={`Open source of ${actionTitle()}`}
              disabled={!props.sourceOpen} onPress={() => { if (props.sourceOpen) props.select(); }}
              class="min-w-0 flex-1 flex-row items-center gap-1 overflow-hidden rounded-(--radius-control) px-1.5 py-1 hover:bg-control-hover focus-visible:ring-2 ring-ring">
              <Icon name={git() ? "gitBranch" : "terminal"} size={12} />
              <Type role="caption" class="min-w-0 flex-1" lines={1} overflow="ellipsis">{sourceLabel()}</Type>
              <If when={!!props.sourceOpen}><Icon name="arrow" size={12} /></If>
            </Button>
          </If>
          <If when={canExpand()}>
            <Button testID={`expand-${props.entry.id}`} expanded={expanded()} accessibilityLabel={`${expanded() ? "Collapse" : "Expand"} ${actionTitle()} notification`}
              onPress={() => expanded.set(!expanded())} class="shrink-0 rounded-(--radius-control) px-1.5 py-1 hover:bg-control-hover focus-visible:ring-2 ring-ring">
              <Type role="caption">{expanded() ? "Show less" : "Show more"}</Type>
            </Button>
          </If>
          <If when={!hasSource()}><View class="flex-1" /></If>
          <IconButton icon="close" label={`Dismiss ${actionTitle()} notification`} testID={`dismiss-${props.entry.id}`} onPress={props.dismiss} />
        </View>
      </If>
    </View>
  </View>;
}
