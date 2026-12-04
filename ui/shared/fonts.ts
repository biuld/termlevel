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

/** Monospace families for the terminal and the toolbar path; CJK and missing symbols fall back to system fonts via CoreText. */
export const monoFonts = [
  {
    id: "OpenMono Nerd, ui-monospace",
    label: "OpenMono Nerd",
    legacy: ["OpenMono Nerd", "OpenMono", "JetBrains Mono, Sarasa Term SC, ui-monospace", "JetBrains Mono"],
  },
  { id: "Menlo, ui-monospace", label: "Menlo", legacy: ["Menlo", "Menlo, Sarasa Term SC, ui-monospace"] },
  { id: "Monaco, ui-monospace", label: "Monaco", legacy: ["Monaco", "Monaco, Sarasa Term SC, ui-monospace"] },
  { id: "Courier New, ui-monospace", label: "Courier New", legacy: ["Courier New", "Courier New, Sarasa Term SC, ui-monospace"] },
  { id: "Andale Mono, ui-monospace", label: "Andale Mono", legacy: ["Andale Mono", "Andale Mono, Sarasa Term SC, ui-monospace"] },
  { id: "ui-monospace", label: "System Mono", legacy: ["ui-monospace, Sarasa Term SC"] },
] as const;

/** Maps a stored font setting (including legacy bundled/fallback IDs) to a current preset ID. */
export function resolveMonoFont(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const match = monoFonts.find((font) => font.id === stored || (font.legacy as readonly string[]).includes(stored));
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
