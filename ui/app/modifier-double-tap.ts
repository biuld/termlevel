import type { Modifiers } from "nsh";

/** A modifier key as NSH names it in `KeyEvent.key`. */
export type ModifierName = "shift" | "control" | "option" | "command";

const DEFAULT_WINDOW_MS = 300;
const DEFAULT_AFTER_KEY_MS = 100;

export interface DoubleTapConfig {
  /** The modifier whose two taps are the gesture. */
  modifier: ModifierName;
  /** Modifiers that may also be held, for example Option for Option-double Shift. */
  required?: ModifierName[];
  /** Longest gap between the two presses, in milliseconds. */
  windowMs?: number;
  /** A press this soon after another key does not start a tap. */
  afterKeyMs?: number;
}

export type DoubleTapInput =
  | { kind: "down"; modifier: ModifierName; modifiers: Modifiers; at: number }
  | { kind: "up"; modifier: ModifierName; modifiers: Modifiers; at: number }
  | { kind: "other"; at: number }
  | { kind: "focusLost" };

/** Maps a `KeyEvent.key` to the modifier it names, or null for every other key. */
export function modifierName(key: string): ModifierName | null {
  switch (key) {
    case "Shift":
      return "shift";
    case "Control":
      return "control";
    case "Alt":
      return "option";
    case "Meta":
      return "command";
    default:
      return null;
  }
}

/**
 * Detects two clean taps of one modifier and fires on the release of the
 * second tap, as IntelliJ's Search Everywhere does. A key pressed while the
 * modifier is held cancels the gesture, so typing capitals does not open it;
 * the release still belongs to the terminal or editor because the detector
 * only observes.
 */
export class ModifierDoubleTap {
  private readonly modifier: ModifierName;
  private readonly required: Set<ModifierName>;
  private readonly windowMs: number;
  private readonly afterKeyMs: number;
  private firstAt: number | null = null;
  private firstReleased = false;
  private secondDown = false;
  private otherAt: number | null = null;

  constructor(config: DoubleTapConfig) {
    this.modifier = config.modifier;
    this.required = new Set(config.required ?? []);
    this.windowMs = config.windowMs ?? DEFAULT_WINDOW_MS;
    this.afterKeyMs = config.afterKeyMs ?? DEFAULT_AFTER_KEY_MS;
  }

  feed(input: DoubleTapInput): ModifierName | null {
    switch (input.kind) {
      case "focusLost":
        this.reset();
        this.otherAt = null;
        return null;
      case "other":
        this.reset();
        this.otherAt = input.at;
        return null;
      case "down":
        return this.down(input.modifier, input.modifiers, input.at);
      case "up":
        return this.up(input.modifier);
      default:
        return null;
    }
  }

  private down(modifier: ModifierName, modifiers: Modifiers, at: number): ModifierName | null {
    if (modifier !== this.modifier) {
      // A required modifier may join the gesture; any other one resets it.
      if (!this.required.has(modifier) || !this.allowed(modifiers)) this.reset();
      return null;
    }
    if (!this.held(modifiers)[this.modifier] || !this.allowed(modifiers) || !this.requiredHeld(modifiers)) {
      this.reset();
      return null;
    }
    if (this.firstAt === null) {
      if (this.otherAt !== null && at - this.otherAt < this.afterKeyMs) {
        this.reset();
        return null;
      }
      this.otherAt = null;
      this.firstAt = at;
      return null;
    }
    if (this.firstReleased && !this.secondDown) {
      if (at - this.firstAt > this.windowMs) {
        this.reset();
        return null;
      }
      this.secondDown = true;
      return null;
    }
    this.reset();
    return null;
  }

  private up(modifier: ModifierName): ModifierName | null {
    if (modifier !== this.modifier) {
      if (!this.required.has(modifier)) this.reset();
      return null;
    }
    if (this.firstAt === null) return null;
    if (!this.firstReleased) {
      this.firstReleased = true;
      return null;
    }
    if (this.secondDown) {
      this.reset();
      return modifier;
    }
    this.reset();
    return null;
  }

  private allowed(modifiers: Modifiers): boolean {
    const held = this.held(modifiers);
    return (Object.keys(held) as ModifierName[]).every(
      (name) => !held[name] || name === this.modifier || this.required.has(name),
    );
  }

  private requiredHeld(modifiers: Modifiers): boolean {
    const held = this.held(modifiers);
    for (const name of this.required) if (!held[name]) return false;
    return true;
  }

  private held(modifiers: Modifiers): Record<ModifierName, boolean> {
    return {
      shift: modifiers.shift,
      control: modifiers.control,
      option: modifiers.alt,
      command: modifiers.platform,
    };
  }

  private reset(): void {
    this.firstAt = null;
    this.firstReleased = false;
    this.secondDown = false;
  }
}
