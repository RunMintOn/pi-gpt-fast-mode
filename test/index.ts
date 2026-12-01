import { afterEach, beforeEach, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fastModeExtension, {
  CONFIG_FIELD,
  DEFAULT_SHORTCUT,
  FAST_SERVICE_TIER,
  KEYBINDING_FIELD,
  STATUS_ID,
  RESERVED_SHORTCUTS,
  TARGET_MODEL,
  TARGET_PROVIDER,
  loadDefaultEnabled,
  loadShortcuts,
  normalizeShortcutSetting,
  resolveKeybindingsPath,
  resolvePiFilePath,
  resolveSettingsPath,
  saveDefaultEnabled,
  shouldApplyFastMode,
  withFastServiceTier,
} from "../src/pi-gpt-fast-mode.ts";

const requireModule = createRequire(import.meta.url);
const settingsLockfile = requireModule("proper-lockfile") as {
  lockSync: (path: string, options?: { realpath?: boolean }) => () => void;
};

type MockCtx = ReturnType<typeof createCtx>;

function createMockPi() {
  const commands = new Map<string, { handler: (args: string, ctx: MockCtx) => Promise<void> | void }>();
  const shortcuts = new Map<string, { handler: (ctx: MockCtx) => Promise<void> | void }>();
  const handlers = new Map<string, (event: any, ctx: MockCtx) => unknown>();

  return {
    commands,
    shortcuts,
    handlers,
    registerCommand(name: string, options: { handler: (args: string, ctx: MockCtx) => Promise<void> | void }) {
      commands.set(name, options);
    },
    registerShortcut(shortcut: string, options: { handler: (ctx: MockCtx) => Promise<void> | void }) {
      shortcuts.set(shortcut, options);
    },
    on(event: string, handler: (event: any, ctx: MockCtx) => unknown) {
      handlers.set(event, handler);
    },
  };
}

function createCtx(model = { provider: TARGET_PROVIDER, id: TARGET_MODEL }) {
  const notifications: Array<{ message: string; level: string }> = [];
  const statuses: Array<{ id: string; value?: string }> = [];

  return {
    model,
    notifications,
    statuses,
    ui: {
      theme: {
        fg(color: "dim" | "warning", text: string) {
          return `<${color}>${text}</${color}>`;
        },
      },
      notify(message: string, level = "info") {
        notifications.push({ message, level });
      },
      setStatus(id: string, value?: string) {
        statuses.push({ id, value });
      },
    },
  };
}

let previousPiDir: string | undefined;
let previousXdg: string | undefined;

beforeEach(() => {
  previousPiDir = process.env.PI_CODING_AGENT_DIR;
  previousXdg = process.env.XDG_CONFIG_HOME;
});

afterEach(() => {
  if (previousPiDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousPiDir;

  if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = previousXdg;
});

test("patches only supported GPT payloads", () => {
  expect(shouldApplyFastMode({ provider: "openai", id: "gpt-5.4-nano" }, { model: "gpt-5.4-nano" })).toBe(false);
  expect(shouldApplyFastMode({ provider: "openai", id: "gpt-5.6-mars" }, { model: "gpt-5.6-mars" })).toBe(false);
  expect(shouldApplyFastMode({ provider: "openai", id: "gpt-6" }, { model: "gpt-6" })).toBe(false);
  expect(shouldApplyFastMode({ provider: "openai", id: "gpt-6-terra" }, { model: "gpt-6-terra" })).toBe(false);
  const healthcare = "gpt-6.2-astra-healthcare";
  expect(shouldApplyFastMode({ provider: "openai", id: healthcare }, { model: healthcare })).toBe(false);
  expect(shouldApplyFastMode({ provider: TARGET_PROVIDER, id: "gpt-5.6-sol" }, { model: TARGET_MODEL })).toBe(false);
  expect(withFastServiceTier({ model: TARGET_MODEL, input: [] })).toEqual({
    model: TARGET_MODEL,
    input: [],
    service_tier: FAST_SERVICE_TIER,
  });
});

test.each(["gpt-6.1-sol", "gpt-6.2-astra", "gpt-6.2-sol"])("toggles Fast mode for %s on both OpenAI providers", async (id) => {
  const tempDir = mkdtempSync(join(tmpdir(), "pi-gpt-fast-mode-"));

  try {
    process.env.PI_CODING_AGENT_DIR = tempDir;
    delete process.env.XDG_CONFIG_HOME;
    const pi = createMockPi();
    fastModeExtension(pi as unknown as Parameters<typeof fastModeExtension>[0]);

    const payloadHook = pi.handlers.get("before_provider_request")!;
    const modelSelect = pi.handlers.get("model_select")!;
    const command = pi.commands.get("fast")!;
    const payload = { model: id, input: [], store: false };
    const ctx = createCtx({ provider: "openai", id });

    expect(payloadHook({ payload }, ctx)).toBeUndefined();
    await command.handler("", ctx);

    for (const provider of ["openai", "openai-codex"]) {
      ctx.model = { provider, id };
      modelSelect({}, ctx);
      expect(ctx.statuses.at(-1)?.value).toBe("<dim>[</dim><warning>fast</warning><dim>]</dim>");
      expect(payloadHook({ payload }, ctx)).toEqual({ ...payload, service_tier: "priority" });
      expect(payloadHook({ payload: { model: "gpt-6-sol" } }, ctx)).toBeUndefined();
    }
    expect(payload).toEqual({ model: id, input: [], store: false });

    ctx.model = { provider: "other", id };
    expect(payloadHook({ payload }, ctx)).toBeUndefined();

    await command.handler("", ctx);
    for (const provider of ["openai", "openai-codex"]) {
      ctx.model = { provider, id };
      expect(payloadHook({ payload }, ctx)).toBeUndefined();
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("allows the current GPT model for one provider and remembers it across Pi instances", async () => {
  const tempDir = mkdtempSync(join(tmpdir(), "pi-gpt-fast-mode-"));

  try {
    process.env.PI_CODING_AGENT_DIR = tempDir;
    const settingsPath = join(tempDir, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ theme: "dark", [CONFIG_FIELD]: { enabled: false } }), "utf8");

    const pi = createMockPi();
    fastModeExtension(pi as unknown as Parameters<typeof fastModeExtension>[0]);
    const command = pi.commands.get("fast")!;
    const payloadHook = pi.handlers.get("before_provider_request")!;
    const id = "gpt-6.3-sol";
    const ctx = createCtx({ provider: "openai", id });
    const payload = { model: id, input: [] };

    await command.handler("allow", ctx);
    expect(payloadHook({ payload }, ctx)).toBeUndefined();

    await command.handler("", ctx);
    expect(ctx.statuses.at(-1)?.value).toBe("<dim>[</dim><warning>fast</warning><dim>]</dim>");
    expect(payloadHook({ payload }, ctx)).toEqual({ ...payload, service_tier: "priority" });
    await command.handler("allow", ctx);

    ctx.model = { provider: "other", id };
    await command.handler("allow", ctx);
    expect(payloadHook({ payload }, ctx)).toBeUndefined();
    expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
      theme: "dark",
      [CONFIG_FIELD]: { enabled: true, allowedModels: ["openai/gpt-6.3-sol"] },
    });

    const newPi = createMockPi();
    fastModeExtension(newPi as unknown as Parameters<typeof fastModeExtension>[0]);
    const request = newPi.handlers.get("before_provider_request")!;
    ctx.model = { provider: "openai-codex", id };
    expect(request({ payload }, ctx)).toBeUndefined();
    ctx.model = { provider: "openai", id };
    expect(request({ payload }, ctx)).toEqual({ ...payload, service_tier: "priority" });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

for (const reason of ["manual", "threshold", "overflow"]) {
  for (const outcome of ["success", "failure", "cancelled"]) {
    test(`skips Fast during ${reason} compaction and restores it after ${outcome}`, () => {
      const tempDir = mkdtempSync(join(tmpdir(), "pi-gpt-fast-mode-"));

      try {
        process.env.PI_CODING_AGENT_DIR = tempDir;
        delete process.env.XDG_CONFIG_HOME;
        const settingsPath = join(tempDir, "settings.json");
        const settings = JSON.stringify({ [CONFIG_FIELD]: { enabled: true } });
        writeFileSync(settingsPath, settings, "utf8");
        const pi = createMockPi();
        fastModeExtension(pi as unknown as Parameters<typeof fastModeExtension>[0]);
        const ctx = createCtx();
        const payload = { model: TARGET_MODEL, input: [], store: false };
        const request = () => pi.handlers.get("before_provider_request")!({ payload }, ctx);

        expect(request()).toEqual({ ...payload, service_tier: FAST_SERVICE_TIER });
        pi.handlers.get("session_before_compact")!({ reason, signal: new AbortController().signal }, ctx);
        expect(request()).toBeUndefined();
        expect(request()).toBeUndefined();

        if (outcome === "success") {
          pi.handlers.get("session_compact")!({ reason }, ctx);
        } else {
          pi.handlers.get("session_compact_failed")!({ reason, aborted: outcome === "cancelled" }, ctx);
        }
        expect(request()).toEqual({ ...payload, service_tier: FAST_SERVICE_TIER });
        expect(payload).toEqual({ model: TARGET_MODEL, input: [], store: false });
        expect(readFileSync(settingsPath, "utf8")).toBe(settings);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });
  }
}

test("normalizes shortcut settings", () => {
  expect(normalizeShortcutSetting(undefined)).toEqual(["ctrl+alt+f"]);
  expect(normalizeShortcutSetting([DEFAULT_SHORTCUT])).toEqual([DEFAULT_SHORTCUT]);
  expect(normalizeShortcutSetting(` ${DEFAULT_SHORTCUT} `)).toEqual([DEFAULT_SHORTCUT]);
  expect(RESERVED_SHORTCUTS.has("ctrl+m")).toBe(true);
  expect(normalizeShortcutSetting(["ctrl+m", "", "ctrl+alt+m"])).toEqual(["ctrl+alt+m"]);
  expect(normalizeShortcutSetting(["ctrl+m"])).toEqual([]);
  expect(normalizeShortcutSetting([])).toEqual([]);
  expect(normalizeShortcutSetting("ctrl+m")).toEqual([DEFAULT_SHORTCUT]);
  expect(normalizeShortcutSetting("enter")).toEqual([DEFAULT_SHORTCUT]);
  expect(normalizeShortcutSetting(false)).toEqual([]);
  expect(normalizeShortcutSetting(null)).toEqual([]);
});

test("resolves Pi config file paths from env, XDG, then default", () => {
  expect(resolvePiFilePath("settings.json", { env: { PI_CODING_AGENT_DIR: "~/pi-env" }, home: "/home/test" })).toBe(
    "/home/test/pi-env/settings.json",
  );
  expect(resolveKeybindingsPath({ env: { PI_CODING_AGENT_DIR: "~/pi-env" }, home: "/home/test" })).toBe(
    "/home/test/pi-env/keybindings.json",
  );

  expect(
    resolveSettingsPath({
      env: { XDG_CONFIG_HOME: "/xdg" },
      home: "/home/test",
      exists: (path) => path === "/xdg/pi/agent/settings.json",
    }),
  ).toBe("/xdg/pi/agent/settings.json");

  expect(resolveSettingsPath({ env: {}, home: "/home/test", exists: () => false })).toBe(
    "/home/test/.pi/agent/settings.json",
  );
});

test("persists the global Fast mode state without dropping other settings", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "pi-gpt-fast-mode-"));

  try {
    const envDir = join(tempDir, "agent");
    mkdirSync(envDir, { recursive: true });
    const settingsPath = join(envDir, "settings.json");
    writeFileSync(
      settingsPath,
      JSON.stringify({ theme: "dark", [CONFIG_FIELD]: { enabled: true, custom: "keep" } }),
      "utf8",
    );

    saveDefaultEnabled(false, { env: { PI_CODING_AGENT_DIR: envDir }, home: tempDir });

    expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
      theme: "dark",
      [CONFIG_FIELD]: { enabled: false, custom: "keep" },
    });

    rmSync(settingsPath);
    saveDefaultEnabled(true, { env: { PI_CODING_AGENT_DIR: envDir }, home: tempDir });
    expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
      [CONFIG_FIELD]: { enabled: true },
    });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("refuses to overwrite an invalid settings file", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "pi-gpt-fast-mode-"));

  try {
    const envDir = join(tempDir, "agent");
    mkdirSync(envDir, { recursive: true });
    const settingsPath = join(envDir, "settings.json");
    const invalidSettings = '{"theme":"dark",';
    writeFileSync(settingsPath, invalidSettings, "utf8");

    expect(() =>
      saveDefaultEnabled(true, { env: { PI_CODING_AGENT_DIR: envDir }, home: tempDir }),
    ).toThrow(/Unable to parse settings file/);
    expect(readFileSync(settingsPath, "utf8")).toBe(invalidSettings);
    expect(existsSync(`${settingsPath}.lock`)).toBe(false);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("does not overwrite settings while another writer holds the settings lock", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "pi-gpt-fast-mode-"));

  try {
    const envDir = join(tempDir, "agent");
    mkdirSync(envDir, { recursive: true });
    const settingsPath = join(envDir, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ theme: "dark", [CONFIG_FIELD]: { enabled: true } }), "utf8");

    const releaseLock = settingsLockfile.lockSync(settingsPath, { realpath: false });
    try {
      expect(() =>
        saveDefaultEnabled(false, { env: { PI_CODING_AGENT_DIR: envDir }, home: tempDir }),
      ).toThrow();
      expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
        theme: "dark",
        [CONFIG_FIELD]: { enabled: true },
      });
    } finally {
      releaseLock();
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("syncs the themed footer status across model state", async () => {
  const tempDir = mkdtempSync(join(tmpdir(), "pi-gpt-fast-mode-"));

  try {
    const envDir = join(tempDir, "agent");
    mkdirSync(envDir, { recursive: true });
    writeFileSync(join(envDir, "settings.json"), JSON.stringify({ [CONFIG_FIELD]: { enabled: false } }), "utf8");
    process.env.PI_CODING_AGENT_DIR = envDir;
    delete process.env.XDG_CONFIG_HOME;

    const pi = createMockPi();
    fastModeExtension(pi as unknown as Parameters<typeof fastModeExtension>[0]);

    const ctx = createCtx();
    const sessionStart = pi.handlers.get("session_start")!;
    const modelSelect = pi.handlers.get("model_select")!;
    const sessionShutdown = pi.handlers.get("session_shutdown")!;
    const payloadHook = pi.handlers.get("before_provider_request")!;
    const command = pi.commands.get("fast")!;

    sessionStart({}, ctx);
    expect(ctx.statuses.at(-1)).toEqual({ id: STATUS_ID, value: undefined });

    await command.handler("", ctx);
    expect(ctx.statuses.at(-1)).toEqual({
      id: STATUS_ID,
      value: "<dim>[</dim><warning>fast</warning><dim>]</dim>",
    });

    ctx.model = { provider: "anthropic", id: "claude-opus-4-8" };
    modelSelect({}, ctx);
    expect(ctx.statuses.at(-1)).toEqual({
      id: STATUS_ID,
      value: "<dim>[</dim><warning>fast(unsupported)</warning><dim>]</dim>",
    });
    expect(payloadHook({ payload: { model: "claude-opus-4-8" } }, ctx)).toBeUndefined();

    ctx.model = { provider: TARGET_PROVIDER, id: TARGET_MODEL };
    modelSelect({}, ctx);
    expect(ctx.statuses.at(-1)).toEqual({
      id: STATUS_ID,
      value: "<dim>[</dim><warning>fast</warning><dim>]</dim>",
    });

    await command.handler("", ctx);
    expect(ctx.statuses.at(-1)).toEqual({ id: STATUS_ID, value: undefined });

    sessionShutdown({}, ctx);
    expect(ctx.statuses.at(-1)).toEqual({ id: STATUS_ID, value: undefined });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("loads configured shortcuts and toggles payload patching", async () => {
  const tempDir = mkdtempSync(join(tmpdir(), "pi-gpt-fast-mode-"));

  try {
    const envDir = join(tempDir, "agent");
    mkdirSync(envDir, { recursive: true });
    writeFileSync(join(envDir, "keybindings.json"), JSON.stringify({ [KEYBINDING_FIELD]: ["ctrl+alt+m"] }), "utf8");
    writeFileSync(join(envDir, "settings.json"), JSON.stringify({ [CONFIG_FIELD]: { enabled: true } }), "utf8");

    expect(loadShortcuts({ env: { PI_CODING_AGENT_DIR: envDir }, home: tempDir })).toEqual(["ctrl+alt+m"]);
    expect(loadShortcuts({ env: { PI_CODING_AGENT_DIR: join(tempDir, "missing") }, home: tempDir })).toEqual([
      DEFAULT_SHORTCUT,
    ]);
    expect(loadDefaultEnabled({ env: { PI_CODING_AGENT_DIR: envDir }, home: tempDir })).toBe(true);
    writeFileSync(join(envDir, "settings.json"), JSON.stringify({ [CONFIG_FIELD]: { enabled: false } }), "utf8");
    expect(loadDefaultEnabled({ env: { PI_CODING_AGENT_DIR: envDir }, home: tempDir })).toBe(false);
    writeFileSync(join(envDir, "settings.json"), JSON.stringify({ [CONFIG_FIELD]: { enabled: true } }), "utf8");
    expect(loadDefaultEnabled({ env: { PI_CODING_AGENT_DIR: join(tempDir, "missing") }, home: tempDir })).toBe(false);

    process.env.PI_CODING_AGENT_DIR = envDir;
    delete process.env.XDG_CONFIG_HOME;

    const pi = createMockPi();
    fastModeExtension(pi as unknown as Parameters<typeof fastModeExtension>[0]);

    expect(pi.commands.has("fast")).toBe(true);
    expect(pi.shortcuts.has("ctrl+alt+m")).toBe(true);
    expect(pi.handlers.has("before_provider_request")).toBe(true);
    expect(pi.handlers.has("session_start")).toBe(true);

    const ctx = createCtx();
    const payloadHook = pi.handlers.get("before_provider_request")!;
    const sessionStart = pi.handlers.get("session_start")!;

    expect(payloadHook({ payload: { model: TARGET_MODEL, store: false } }, ctx)).toEqual({
      model: TARGET_MODEL,
      store: false,
      service_tier: FAST_SERVICE_TIER,
    });

    await pi.commands.get("fast")!.handler("", ctx);
    expect(ctx.notifications.at(-1)?.message).toMatch(/disabled/);
    expect(payloadHook({ payload: { model: TARGET_MODEL } }, ctx)).toBeUndefined();

    sessionStart({}, ctx);
    expect(payloadHook({ payload: { model: TARGET_MODEL, store: false } }, ctx)).toBeUndefined();

    const reloadedPi = createMockPi();
    fastModeExtension(reloadedPi as unknown as Parameters<typeof fastModeExtension>[0]);
    const reloadedPayloadHook = reloadedPi.handlers.get("before_provider_request")!;
    expect(reloadedPayloadHook({ payload: { model: TARGET_MODEL, store: false } }, ctx)).toBeUndefined();

    await pi.commands.get("fast")!.handler("", ctx);
    expect(ctx.notifications.at(-1)?.message).toMatch(/enabled/);
    expect(payloadHook({ payload: { model: TARGET_MODEL, store: false } }, ctx)).toEqual({
      model: TARGET_MODEL,
      store: false,
      service_tier: FAST_SERVICE_TIER,
    });

    await pi.commands.get("fast")!.handler("", ctx);
    expect(ctx.notifications.at(-1)?.message).toMatch(/disabled/);
    expect(payloadHook({ payload: { model: TARGET_MODEL, store: false } }, ctx)).toBeUndefined();

    const unsupportedCtx = createCtx({ provider: "anthropic", id: "claude-opus-4-8" });
    await pi.shortcuts.get("ctrl+alt+m")!.handler(unsupportedCtx);
    expect(payloadHook({ payload: { model: "claude-opus-4-8" } }, unsupportedCtx)).toBeUndefined();
    expect(unsupportedCtx.notifications.at(-1)?.level).toBe("warning");
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
