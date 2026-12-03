import { colorScheme, platform, token } from "nsh";
import type { MacOsBackdropMaterial } from "nsh";
import type { Backdrop } from "nsh/desktop";
import type { WindowTranslucency } from "../state";

/**
 * The frosted macOS window floor: one native `NSVisualEffectView` behind the window.
 * Dark mode shows the material as is. Light mode adds a milk-white glaze, because a
 * light material over dark content behind the window reads as muddy gray. Panels stay opaque.
 */
export const isMacWindowBackdrop = platform.os === "macos";

type Level = Exclude<WindowTranslucency, "off">;

/** Native materials from most opaque to most see-through. */
const materials: Record<"light" | "dark", Record<Level, MacOsBackdropMaterial>> = {
  light: { low: "windowBackground", medium: "sidebar", high: "sidebar" },
  dark: { low: "windowBackground", medium: "sidebar", high: "fullScreenUI" },
};

/** Opacity of the light-mode `window-glaze`: enough to stay milk white over any wallpaper. */
const lightGlaze: Record<Level, number> = { low: 0.88, medium: 0.72, high: 0.56 };

function frosted(level: WindowTranslucency): level is Level {
  return isMacWindowBackdrop && level !== "off";
}

function scheme(): "light" | "dark" {
  return colorScheme() === "dark" ? "dark" : "light";
}

/** The window is see-through with no window-level material, so only the root view's material shows. */
export function windowBackdropAttributes(level: WindowTranslucency): { transparent: boolean; backdrop: Backdrop } {
  return { transparent: frosted(level), backdrop: "none" };
}

export function rootViewBackdrop(level: WindowTranslucency) {
  if (!isMacWindowBackdrop) return undefined;
  const material = materials[scheme()][level === "off" ? "low" : level];
  return { backdrop: { material, blending: "behindWindow" as const, state: "followsWindowActiveState" as const } };
}

/** Opaque `chrome` when off; a milk glaze in light mode; clear in dark mode so the material shows. */
export function windowFloorColor(level: WindowTranslucency): string {
  if (!frosted(level)) return token("chrome");
  if (scheme() === "dark") return "transparent";
  const alpha = Math.round(lightGlaze[level] * 255).toString(16).padStart(2, "0");
  return `${token("window-glaze").slice(0, 7)}${alpha}`;
}
