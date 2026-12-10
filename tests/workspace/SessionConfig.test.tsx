import { expect, open, test } from "nsh/test";
import {
  buildSessionOpenOptions,
  buildSessionRetryOptions,
  isValidEnvVarName,
  parseSettingsSnapshot,
  parseShellArgs,
  resolveNewTabCwd,
  sanitizeSessionEnv,
  serializeSettingsSnapshot,
  SETTINGS_VERSION,
} from "../../ui/state";

const options = {
  platform: "macos" as const,
  width: 1400,
  height: 900,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

test("parseShellArgs splits POSIX-quoted arguments and reports syntax errors", () => {
  expect(parseShellArgs("")).toEqual({ args: [], error: null });
  expect(parseShellArgs("--no-rcs -o vi")).toEqual({ args: ["--no-rcs", "-o", "vi"], error: null });
  expect(parseShellArgs(`-c "echo 'hello world'" --flag=a\\ b`)).toEqual({
    args: ["-c", "echo 'hello world'", "--flag=a b"],
    error: null,
  });
  expect(parseShellArgs(`'single quoted' ""`)).toEqual({
    args: ["single quoted", ""],
    error: null,
  });
  expect(parseShellArgs(`"unclosed`).error).toContain("Unclosed double quote");
  expect(parseShellArgs(`'unclosed`).error).toContain("Unclosed single quote");
  expect(parseShellArgs(`trailing\\`).error).toContain("Trailing backslash");
});

test("env validation, cwd resolution, and local vs remote launch option isolation", () => {
  expect(isValidEnvVarName("EDITOR")).toBe(true);
  expect(isValidEnvVarName("_FOO_2")).toBe(true);
  expect(isValidEnvVarName("1BAD")).toBe(false);
  expect(isValidEnvVarName("A=B")).toBe(false);

  expect(sanitizeSessionEnv([
    { name: " EDITOR ", value: "nvim" },
    { name: "1BAD", value: "skip" },
    { name: "EMPTY", value: "" },
    { name: "NULLVAL", value: "a\0b" },
  ])).toEqual([
    { name: "EDITOR", value: "nvim" },
    { name: "EMPTY", value: "" },
  ]);

  // Group directory always wins regardless of newTabDirectory.
  expect(resolveNewTabCwd({
    groupCwd: "/work/repo",
    activeTabCwd: "/tmp",
    newTabDirectory: "custom",
    defaultWorkingDirectory: "~/Projects",
  })).toBe("/work/repo");

  // Inherit follows same host only.
  expect(resolveNewTabCwd({
    targetHostId: "local",
    activeTabCwd: "/tmp/local",
    activeTabHostId: "local",
    newTabDirectory: "inherit",
    defaultWorkingDirectory: "~/Projects",
  })).toBe("/tmp/local");
  expect(resolveNewTabCwd({
    targetHostId: "remote-1",
    activeTabCwd: "/tmp/local",
    activeTabHostId: "local",
    newTabDirectory: "inherit",
    defaultWorkingDirectory: "~/Projects",
  })).toBe("~");
  expect(resolveNewTabCwd({
    targetHostId: "remote-1",
    activeTabCwd: "/srv/app",
    activeTabHostId: "remote-1",
    newTabDirectory: "inherit",
    defaultWorkingDirectory: "~/Projects",
  })).toBe("/srv/app");

  // Custom directory applies locally and safely falls back to ~ on remote hosts.
  expect(resolveNewTabCwd({
    targetHostId: "local",
    newTabDirectory: "custom",
    defaultWorkingDirectory: "~/Projects",
  })).toBe("~/Projects");
  expect(resolveNewTabCwd({
    targetHostId: "remote-1",
    newTabDirectory: "custom",
    defaultWorkingDirectory: "~/Projects",
  })).toBe("~");

  const settings = {
    defaultShell: () => "/opt/homebrew/bin/fish",
    defaultShellArgs: () => `--private -C "set -g x 1"`,
    loginShell: () => false,
    sessionEnv: () => [
      { name: "EDITOR", value: "nvim" },
      { name: "BAD NAME", value: "ignored" },
    ],
    terminalIdentity: () => "termlevel",
    shellIntegration: () => true,
  };

  const localOpen = buildSessionOpenOptions({
    cwd: "~/Projects",
    foreground: "#fff",
    background: "#000",
    hostId: "local",
    settings,
  });
  expect(localOpen.shell).toBe("/opt/homebrew/bin/fish");
  expect(localOpen.args).toEqual(["--private", "-C", "set -g x 1"]);
  expect(localOpen.loginShell).toBe(false);
  expect(localOpen.env).toEqual([{ name: "EDITOR", value: "nvim" }]);

  // Remote open must never forward local macOS shell paths or local shell args.
  const remoteOpen = buildSessionOpenOptions({
    cwd: "~",
    foreground: "#fff",
    background: "#000",
    hostId: "linux-box",
    settings,
  });
  expect(remoteOpen.shell).toBeUndefined();
  expect(remoteOpen.args).toBeUndefined();
  expect(remoteOpen.loginShell).toBe(false);
  expect(remoteOpen.env).toEqual([{ name: "EDITOR", value: "nvim" }]);

  const remoteRetry = buildSessionRetryOptions({
    sessionId: "linux-box::s1",
    cwd: "/srv",
    shell: "/usr/bin/zsh",
    isRemote: true,
    foreground: "#fff",
    background: "#000",
    settings,
  });
  expect(remoteRetry.shell).toBe("/usr/bin/zsh");
  expect(remoteRetry.args).toBeUndefined();
  expect(remoteRetry.replaceArgs).toBeUndefined();
  expect(remoteRetry.env).toEqual([{ name: "EDITOR", value: "nvim" }]);
  expect(remoteRetry.replaceEnv).toBe(true);
});

test("settings snapshot parses and serializes session configuration cleanly", () => {
  const raw = JSON.stringify({
    version: SETTINGS_VERSION,
    defaultShell: " /opt/homebrew/bin/zsh ",
    defaultShellArgs: " --no-rcs ",
    loginShell: false,
    newTabDirectory: "custom",
    defaultWorkingDirectory: "~/Code",
    sessionEnv: [
      { name: "FOO", value: "bar" },
      { name: "1INVALID", value: "drop" },
    ],
  });
  const parsed = parseSettingsSnapshot(raw);
  expect(parsed).not.toBeNull();
  expect(parsed!.defaultShell).toBe("/opt/homebrew/bin/zsh");
  expect(parsed!.defaultShellArgs).toBe("--no-rcs");
  expect(parsed!.loginShell).toBe(false);
  expect(parsed!.newTabDirectory).toBe("custom");
  expect(parsed!.defaultWorkingDirectory).toBe("~/Code");
  expect(parsed!.sessionEnv).toEqual([{ name: "FOO", value: "bar" }]);

  const roundTrip = parseSettingsSnapshot(serializeSettingsSnapshot(parsed!));
  expect(roundTrip).toEqual(parsed);
});

test("session configuration is editable, validated, and persisted in Settings -> Terminal", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { workspace: JSON.stringify({ version: 1 }) },
  });
  let savedSettings: string;
  try {
    await app.waitFor("id:settings");
    await app.press("id:settings");
    await app.press("id:settings-terminal");
    await app.waitFor("id:session-default-shell");

    await app.type("id:session-default-shell", "/bin/zsh");
    await app.type("id:session-shell-args", `"unclosed`);
    await app.waitFor("id:session-shell-args-error");

    await app.clear("id:session-shell-args");
    await app.type("id:session-shell-args", "--no-rcs");
    await app.waitUntil(() => app.count("id:session-shell-args-error") === 0);

    await app.press("id:session-login-shell");
    await app.press("id:new-tab-dir-custom");
    await app.waitFor("id:session-default-cwd");
    await app.type("id:session-default-cwd", "~/Projects");

    await app.press("id:session-env-add");
    await app.waitFor("id:session-env-name-0");
    await app.type("id:session-env-name-0", "1BAD");
    await app.waitFor("id:session-env-error");
    await app.clear("id:session-env-name-0");
    await app.type("id:session-env-name-0", "EDITOR");
    await app.type("id:session-env-value-0", "nvim");
    await app.waitUntil(() => app.count("id:session-env-error") === 0);

    await app.waitUntil(() => {
      const raw = app.storage().settings;
      if (!raw) return false;
      const doc = JSON.parse(raw);
      return doc.sessionEnv?.[0]?.value === "nvim";
    });
    const doc = JSON.parse(app.storage().settings);
    expect(doc.defaultShell).toBe("/bin/zsh");
    expect(doc.defaultShellArgs).toBe("--no-rcs");
    expect(doc.loginShell).toBe(false);
    expect(doc.newTabDirectory).toBe("custom");
    expect(doc.defaultWorkingDirectory).toBe("~/Projects");
    expect(doc.sessionEnv).toEqual([{ name: "EDITOR", value: "nvim" }]);
    savedSettings = app.storage().settings;
  } finally { app.dispose(); }

  const restored = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { workspace: JSON.stringify({ version: 1 }), settings: savedSettings },
  });
  try {
    await restored.waitFor("id:settings");
    await restored.press("id:settings");
    await restored.press("id:settings-terminal");
    await restored.waitFor("id:session-default-shell");
    await restored.waitFor("id:session-default-cwd");
    await restored.waitFor("id:session-env-name-0");
  } finally { restored.dispose(); }
});
