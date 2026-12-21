import { colorScheme, Image, View, token } from "nsh";
import type { TerminalStatusInfo } from "termlevel/native";
import { Icon, type IconName } from "./icons";
import { programAppName } from "./notify";
import { groupColor, type GroupColor } from "./theme";
import { WorkingIndicator, type WorkingIndicatorKind } from "./WorkingIndicator";
import codex from "../../resources/agents/codex.svg";
import claude from "../../resources/agents/claude-code.svg";
import grok from "../../resources/agents/grok.svg";
import pi from "../../resources/agents/pi.svg";
import opencodeDark from "../../resources/agents/opencode-dark.svg";
import opencodeLight from "../../resources/agents/opencode-light.svg";
import antigravity from "../../resources/agents/antigravity.svg";

const agentImages = {
  codex,
  "claude-code": claude,
  grok,
  "grok-build": grok,
  pi,
  opencode: opencodeDark,
  antigravity,
} as const;

function agentForApp(app?: string | null) {
  if (!app || !Object.prototype.hasOwnProperty.call(agentImages, app)) return null;
  const key = app as keyof typeof agentImages;
  return { name: programAppName(app) ?? app, image: agentImages[key] };
}

function AgentIcon(props: { app: string; size: number }) {
  const agent = () => agentForApp(props.app);
  const source = () => props.app === "opencode" && colorScheme() === "light" ? opencodeLight : agent()?.image;
  return <Image src={source()} style={{ width: props.size, height: props.size, objectFit: "contain", pointerEvents: "none" }} />;
}

export function idleTerminalAgent(status?: TerminalStatusInfo) {
  return status?.state === "idle" ? agentForApp(status.agentApp) : null;
}

export function terminalStatusColor(state?: string, group?: GroupColor, neutral = token("icon")) {
  switch (state) {
    case "working": return group ? groupColor(group) : token("primary");
    case "blocked": return token("notification-warning");
    case "done": return token("notification-success");
    case "error": case "hostError": case "exited": return token("destructive");
    default: return group ? groupColor(group) : neutral;
  }
}

export type RemoteConnectionState = "disconnected" | "connecting" | "missing";

export function TerminalStatusIcon(props: {
  status?: TerminalStatusInfo;
  group?: GroupColor;
  indicator: WorkingIndicatorKind;
  pinned?: boolean;
  active?: boolean;
  connectionState?: RemoteConnectionState;
  neutralColor?: string;
  testID?: string;
  size?: number;
}) {
  const conn = () => props.connectionState;
  const state = () => props.status?.state;
  const working = () => !conn() && state() === "working";
  const agent = () => !conn() ? idleTerminalAgent(props.status) : null;
  const app = () => props.status?.agentApp ?? "";
  const color = () => {
    if (conn() === "connecting") return token("primary");
    if (conn() === "disconnected" || conn() === "missing") return token("subtle-foreground");
    return terminalStatusColor(state(), props.group, props.neutralColor ?? token(props.active ? "icon-active" : "icon"));
  };
  const icon = (): IconName => {
    if (conn() === "disconnected" || conn() === "connecting") return "plug";
    if (conn() === "missing") return "alert";
    switch (state()) {
      case "done": return "check";
      case "blocked": return "alert";
      case "error": case "hostError": case "exited": return "xCircle";
      default: return props.pinned ? "pin" : "terminal";
    }
  };
  const statusTag = () => conn() ?? (working() ? "working" : agent() ? app() : icon());
  return <View testID={props.testID}
    accessibilityLabel={`status-icon:${statusTag()}`}>
    <If when={working()}><WorkingIndicator kind={props.indicator} size={props.size} color={color()} /></If>
    <If when={!!agent()}><AgentIcon app={app()} size={props.size ?? 15} /></If>
    <If when={!working() && !agent()}><Icon name={icon()} size={props.size ?? 13} color={color()} /></If>
  </View>;
}
