import { token } from "nsh";
import type { IconName } from "./icons";

export type HostVisualState = "connected" | "disconnected" | "error" | "connecting";

/** Semantic icon color representing host connection health. */
export function hostStatusIconColor(state: HostVisualState): string {
  switch (state) {
    case "connected": return token("notification-success");
    case "connecting": return token("primary");
    case "error": return token("destructive");
    default: return token("subtle-foreground");
  }
}

export const hostIconIds = [
  "server",
  "cloud",
  "desktop",
  "laptop",
  "cpu",
  "box",
  "globe",
] as const;

export type HostIconId = (typeof hostIconIds)[number];

export const hostIconPalette: readonly { id: HostIconId; label: string; icon: IconName }[] = [
  { id: "server", label: "Server", icon: "hostServer" },
  { id: "cloud", label: "Cloud", icon: "hostCloud" },
  { id: "desktop", label: "Desktop", icon: "hostDesktop" },
  { id: "laptop", label: "Laptop", icon: "hostLaptop" },
  { id: "cpu", label: "Compute", icon: "hostCpu" },
  { id: "box", label: "Container", icon: "hostBox" },
  { id: "globe", label: "Remote", icon: "hostGlobe" },
];

export const LOCAL_HOST_ICON: IconName = "hostLaptop";

const iconById: Record<HostIconId, IconName> = {
  server: "hostServer",
  cloud: "hostCloud",
  desktop: "hostDesktop",
  laptop: "hostLaptop",
  cpu: "hostCpu",
  box: "hostBox",
  globe: "hostGlobe",
};

export function isHostIconId(value: unknown): value is HostIconId {
  return typeof value === "string" && (hostIconIds as readonly string[]).includes(value);
}

/** Deterministic default assignment: first unused icon in palette order, cycling once full. */
export function nextDefaultHostIcon(existing: readonly { icon?: HostIconId | null }[]): HostIconId {
  const used = new Set(existing.map((item) => item.icon).filter((value): value is HostIconId => isHostIconId(value)));
  const unused = hostIconIds.find((id) => !used.has(id));
  return unused ?? hostIconIds[existing.length % hostIconIds.length];
}

/** Resolves a configured remote host's icon deterministically by explicit choice or list index. */
export function resolveHostIconId(
  host: { id: string; icon?: HostIconId | null } | undefined,
  allHosts: readonly { id: string; icon?: HostIconId | null }[],
): HostIconId {
  if (host?.icon && isHostIconId(host.icon)) return host.icon;
  if (!host) return "server";
  const index = allHosts.findIndex((item) => item.id === host.id);
  return hostIconIds[(index >= 0 ? index : 0) % hostIconIds.length];
}

export function hostIconName(id: HostIconId): IconName {
  return iconById[id];
}
