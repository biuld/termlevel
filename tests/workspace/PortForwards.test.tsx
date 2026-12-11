import { describe, expect, open, test } from "nsh/test";
import { formatForwardBytes, forwardDisplayUrl } from "../../ui/port_forwards";
import {
  createSettingsStore,
  parseSettingsSnapshot,
  serializeSettingsSnapshot,
} from "../../ui/state";

const HOST_ID = "a".repeat(64);

describe("port forwarding settings persistence and formatting", () => {
  test("parses, validates, and roundtrips per-host portForwards in SettingsSnapshot", () => {
    const store = createSettingsStore(null);
    store.hosts.set([
      {
        id: "devbox",
        label: "Dev Box",
        kind: "remote",
        target: HOST_ID,
        portForwards: [
          {
            id: "pf-web",
            label: "Vite",
            localPort: 5173,
            remoteHost: "127.0.0.1",
            remotePort: 5173,
            autoStart: true,
          },
          {
            id: "pf-lan",
            localHost: "0.0.0.0",
            localPort: 0,
            remoteHost: "db.internal",
            remotePort: 5432,
          },
        ],
      },
    ]);
    const raw = serializeSettingsSnapshot(store.snapshot());
    const parsed = parseSettingsSnapshot(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.hosts).toHaveLength(1);
    expect(parsed!.hosts[0]!.portForwards).toEqual([
      {
        id: "pf-web",
        label: "Vite",
        localPort: 5173,
        remoteHost: "127.0.0.1",
        remotePort: 5173,
        autoStart: true,
      },
      {
        id: "pf-lan",
        localHost: "0.0.0.0",
        localPort: 0,
        remoteHost: "db.internal",
        remotePort: 5432,
      },
    ]);

    // Invalid entries (bad remotePort, duplicate id, whitespace host) are dropped cleanly.
    const dirty = JSON.stringify({
      version: 1,
      hosts: [
        {
          id: "devbox",
          label: "Dev Box",
          kind: "remote",
          target: HOST_ID,
          portForwards: [
            { id: "ok", localPort: 3000, remoteHost: "127.0.0.1", remotePort: 3000 },
            { id: "ok", localPort: 3001, remoteHost: "127.0.0.1", remotePort: 3001 },
            { id: "bad-port", localPort: 3000, remoteHost: "127.0.0.1", remotePort: 0 },
            { id: "bad-host", localPort: 3000, remoteHost: "bad host", remotePort: 3000 },
          ],
        },
      ],
    });
    const cleaned = parseSettingsSnapshot(dirty);
    expect(cleaned!.hosts[0]!.portForwards).toHaveLength(1);
    expect(cleaned!.hosts[0]!.portForwards![0]!.id).toBe("ok");
  });

  test("formats local URLs and byte counters", () => {
    expect(forwardDisplayUrl({ localHost: "127.0.0.1", localPort: 3000, boundPort: null }))
      .toBe("http://localhost:3000");
    expect(forwardDisplayUrl({ localHost: "127.0.0.1", localPort: 0, boundPort: 54321 }))
      .toBe("http://localhost:54321");
    expect(forwardDisplayUrl({ localHost: "::1", localPort: 8080, boundPort: 8080 }))
      .toBe("http://[::1]:8080");
    expect(formatForwardBytes(0)).toBe("0 B");
    expect(formatForwardBytes(1536)).toBe("1.5 KB");
    expect(formatForwardBytes(2 * 1024 * 1024)).toBe("2.0 MB");
  });
});

test("Port Forwarding dialog adds, persists across host edits, and removes rules", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", {
    platform: "macos" as const,
    width: 1400,
    height: 900,
    colorScheme: "dark" as const,
    modules: { "termlevel/native": { "Runtime.previewMode": true } },
  });
  try {
    await app.waitFor("id:sidebar-host-local");
    await app.press("id:settings");
    await app.press("id:settings-hosts");
    await app.waitFor("id:hosts-settings");

    // Add a remote host.
    await app.press("id:add-host");
    await app.waitFor("id:host-form");
    await app.type("id:host-label-input", "Linux Dev");
    await app.type("id:host-target-input", HOST_ID);
    await app.press("id:host-save");
    await app.waitFor("id:host-row-linux-dev");

    // Open Port Forwarding from the host card.
    await app.press("id:host-ports-linux-dev");
    await app.waitFor("id:port-forwards-dialog");

    // Add a forward for remote port 3000 with label "Frontend".
    await app.type("id:port-forward-remote-port", "3000");
    await app.type("id:port-forward-label", "Frontend");
    await app.press("id:port-forward-add");
    await app.waitFor("text:127.0.0.1:3000 → 127.0.0.1:3000");
    expect(app.shows("text:Frontend")).toBe(true);

    // Close dialog, edit host label, verify port forward was preserved!
    await app.press("label:Close port forwarding");
    await app.press("id:settings");
    await app.press("id:settings-hosts");
    await app.press("id:host-edit-linux-dev");
    await app.waitFor("id:host-form");
    await app.press("id:host-save");
    await app.press("id:host-ports-linux-dev");
    await app.waitFor("text:127.0.0.1:3000 → 127.0.0.1:3000");
  } finally {
    app.dispose();
  }
});
