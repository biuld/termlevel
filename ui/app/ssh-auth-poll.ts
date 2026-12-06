import { cleanup, signal, type Signal } from "nsh";
import { Hosts, type SshAuthPrompt } from "termlevel/native";

export interface SshAuthController {
  prompt: Signal<SshAuthPrompt | null>;
  poll(): void;
  startFallback(): void;
  respond(id: string, accepted: boolean, response: string | null): void;
}

/** Polls and answers pending native SSH askpass prompts for `WorkspaceApp`. */
export function createSshAuthController(preview: boolean, pushDrivenSync: boolean): SshAuthController {
  const prompt = signal<SshAuthPrompt | null>(null);

  function apply(next: SshAuthPrompt | null | undefined) {
    const prev = prompt();
    if ((next?.id ?? null) !== (prev?.id ?? null)) {
      prompt.set(next ?? null);
    }
  }

  function poll() {
    if (preview) return;
    try {
      const fn = (Hosts as unknown as {
        pendingAuthPrompt?: () => SshAuthPrompt | null | Promise<SshAuthPrompt | null>;
      }).pendingAuthPrompt;
      if (typeof fn !== "function") return;
      const result = fn();
      if (result && typeof (result as Promise<SshAuthPrompt | null>).then === "function") {
        void (result as Promise<SshAuthPrompt | null>).then(
          (resolved) => apply(resolved),
          () => { /* ignore in mocked headless runs */ },
        );
      } else {
        apply(result as SshAuthPrompt | null);
      }
    } catch {
      // Ignore in mocked headless runs without askpass bindings.
    }
  }

  let fallbackActive = false;
  function startFallback() {
    if (preview || fallbackActive) return;
    fallbackActive = true;
    const timer = setInterval(poll, 120);
    cleanup(() => clearInterval(timer));
  }

  if (!preview) {
    poll();
    if (!pushDrivenSync) startFallback();
  }

  function respond(id: string, accepted: boolean, response: string | null) {
    try {
      const fn = (Hosts as unknown as {
        respondAuthPrompt?: (promptId: string, ok: boolean, value: string | null) => boolean;
      }).respondAuthPrompt;
      fn?.(id, accepted, response);
    } catch {
      // Ignore in mocked headless runs.
    }
    prompt.set(null);
    poll();
  }

  return { prompt, poll, startFallback, respond };
}
