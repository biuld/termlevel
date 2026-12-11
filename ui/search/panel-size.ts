import { signal } from "nsh";

export const DEFAULT_PANEL_WIDTH = 680;
export const DEFAULT_PANEL_HEIGHT = 500;
export const MIN_PANEL_WIDTH = 480;
export const MIN_PANEL_HEIGHT = 320;
export const COMPACT_HEADER_WIDTH_THRESHOLD = 600;
export const PREVIEW_WIDTH_THRESHOLD = 860;
const WINDOW_MARGIN = 16;

export interface PanelSize {
  width: number;
  height: number;
}

/**
 * Process-scoped ephemeral floating panel size. Remembers manual drag-resizing
 * across panel re-opens during the current App session and resets on restart.
 */
const remembered = signal<PanelSize | null>(null);

export function rememberedPanelSize(): PanelSize | null {
  return remembered();
}

export function setRememberedPanelSize(size: PanelSize | null) {
  remembered.set(size);
}

export function clampPanelSize(size: PanelSize, windowWidth: number, windowHeight: number): PanelSize {
  const maxWidth = Math.max(320, windowWidth - WINDOW_MARGIN);
  const maxHeight = Math.max(240, windowHeight - WINDOW_MARGIN);
  const minWidth = Math.min(MIN_PANEL_WIDTH, maxWidth);
  const minHeight = Math.min(MIN_PANEL_HEIGHT, maxHeight);
  return {
    width: Math.round(Math.max(minWidth, Math.min(maxWidth, size.width))),
    height: Math.round(Math.max(minHeight, Math.min(maxHeight, size.height))),
  };
}
