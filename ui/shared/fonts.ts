import { setTheme, signal } from "nsh";
import theme from "../../theme.json";

/** Families NSH can resolve on macOS. `system-ui` is the platform font; SF Pro Text is not an installed family. */
export const interfaceFonts = [
  { id: "system-ui", label: "System" },
  { id: "Helvetica Neue", label: "Helvetica Neue" },
  { id: "Avenir Next", label: "Avenir Next" },
  { id: "Gill Sans", label: "Gill Sans" },
  { id: "Futura", label: "Futura" },
  { id: "Georgia", label: "Georgia" },
] as const;

/** Monospace families for the terminal and the toolbar path; every choice keeps bundled Sarasa Term SC as its 2:1 CJK fallback. */
export const monoFonts = [
  { id: "JetBrains Mono, Sarasa Term SC, ui-monospace", label: "JetBrains Mono", legacy: "JetBrains Mono" },
  { id: "Menlo, Sarasa Term SC, ui-monospace", label: "Menlo", legacy: "Menlo" },
  { id: "Monaco, Sarasa Term SC, ui-monospace", label: "Monaco", legacy: "Monaco" },
  { id: "Courier New, Sarasa Term SC, ui-monospace", label: "Courier New", legacy: "Courier New" },
  { id: "Andale Mono, Sarasa Term SC, ui-monospace", label: "Andale Mono", legacy: "Andale Mono" },
  { id: "ui-monospace, Sarasa Term SC", label: "System Mono", legacy: "ui-monospace" },
] as const;

/** Maps a stored font setting (including pre-fallback single-family IDs) to a current preset ID. */
export function resolveMonoFont(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const match = monoFonts.find((font) => font.id === stored || font.legacy === stored);
  return match ? match.id : null;
}

export const interfaceFont = signal<string>(interfaceFonts[0].id);
export const monoFont = signal<string>(theme.cssVars.theme["font-mono"]);

/** Point the theme tokens at the chosen families so `font-sans` and `font-mono` follow. */
export function applyFonts() {
  setTheme({
    cssVars: {
      theme: { ...theme.cssVars.theme, "font-sans": interfaceFont(), "font-mono": monoFont() },
      light: theme.cssVars.light,
      dark: theme.cssVars.dark,
    },
  });
}
