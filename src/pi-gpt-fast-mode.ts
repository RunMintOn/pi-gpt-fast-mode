import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type SettingsLockfile = {
  lockSync: (path: string, options?: { realpath?: boolean }) => () => void;
};

const requireModule = createRequire(import.meta.url);
const settingsLockfile = requireModule("proper-lockfile") as SettingsLockfile;

const BUILT_IN_MODEL_IDS = new Set([
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.5",
  "gpt-5.6",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-6-astra",
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-6.1-sol",
  "gpt-6.2-astra",
  "gpt-6.2-sol",
]);
export const TARGET_PROVIDER = "openai-codex";
export const TARGET_MODEL = "gpt-5.6";
export const FAST_SERVICE_TIER = "priority";
export const CONFIG_FIELD = "pi-gpt-fast-mode";
export const KEYBINDING_FIELD = CONFIG_FIELD;
export const DEFAULT_SHORTCUT = "ctrl+alt+f";
export const RESERVED_SHORTCUTS = new Set(["ctrl+m", "enter", "return"]);
export const STATUS_ID = "fast-mode";

type PiModel = { provider: string; id: string };
type ProviderPayload = Record<string, unknown>;
type PiConfig = Record<string, unknown>;
type ReadTextFile = (path: string, encoding: "utf8") => string;

type PiFileLoadOptions = {
  env?: Record<string, string | undefined>;
  home?: string;
  exists?: (path: string) => boolean;
  readFile?: ReadTextFile;
};

type WriteTextFile = (path: string, data: string, encoding: "utf8") => void;

type PiFileSaveOptions = PiFileLoadOptions & {
  writeFile?: WriteTextFile;
};

function modelKey(model: PiModel): string {
  return `${model.provider}/${model.id}`;
}

function isOpenAiGpt(model: PiModel | undefined): model is PiModel {
  return (model?.provider === "openai" || model?.provider === "openai-codex") && model.id.startsWith("gpt-");
}

function isSupportedModel(model: PiModel | undefined, allowedModels: readonly string[]): boolean {
  return isOpenAiGpt(model) && (BUILT_IN_MODEL_IDS.has(model.id) || allowedModels.includes(modelKey(model)));
}

export function shouldApplyFastMode(
  model: PiModel | undefined,
  payload: unknown,
  allowedModels: readonly string[] = [],
): boolean {
  if (!payload || typeof payload !== "object") return false;
  const requestModel = (payload as ProviderPayload).model;
  return isSupportedModel(model, allowedModels) && requestModel === model?.id;
}

/** Return a patched provider payload that asks OpenAI or Codex for the Fast service tier. */
export function withFastServiceTier(payload: unknown): unknown {
  if (!payload || typeof payload !== "object") return payload;
  return {
    ...(payload as ProviderPayload),
    service_tier: FAST_SERVICE_TIER,
  };
}

function expandHome(input: string, home: string): string {
  if (input === "~") return home;
  if (input.startsWith("~/")) return join(home, input.slice(2));
  return input;
}

/**
 * Resolve a global Pi config file path for this extension to read.
 * Order: PI_CODING_AGENT_DIR, then XDG config locations if present, then Pi's default.
 */
export function resolvePiFilePath(fileName: string, options: PiFileLoadOptions = {}): string {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const exists = options.exists ?? existsSync;

  const piDir = env.PI_CODING_AGENT_DIR?.trim();
  if (piDir) return join(resolve(expandHome(piDir, home)), fileName);

  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim()
    ? resolve(expandHome(env.XDG_CONFIG_HOME, home))
    : join(home, ".config");

  const xdgCandidates = [join(xdgConfigHome, "pi", "agent", fileName), join(xdgConfigHome, "pi", fileName)];

  for (const candidate of xdgCandidates) {
    if (exists(candidate)) return candidate;
  }

  return join(home, ".pi", "agent", fileName);
}

/** Resolve the global Pi keybindings file this extension should read. */
export function resolveKeybindingsPath(options: PiFileLoadOptions = {}): string {
  return resolvePiFilePath("keybindings.json", options);
}

/** Resolve the global Pi settings file this extension should read. */
export function resolveSettingsPath(options: PiFileLoadOptions = {}): string {
  return resolvePiFilePath("settings.json", options);
}

function normalizeShortcutList(values: unknown[]): string[] {
  return values
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .filter((shortcut) => !RESERVED_SHORTCUTS.has(shortcut.toLowerCase()));
}

export function normalizeShortcutSetting(value: unknown): string[] {
  if (value === false || value === null) return [];
  if (Array.isArray(value)) return normalizeShortcutList(value);

  const shortcuts = normalizeShortcutList([value]);
  return shortcuts.length > 0 ? shortcuts : [DEFAULT_SHORTCUT];
}

function readPiJson(path: string, readFile: ReadTextFile): PiConfig | undefined {
  try {
    const raw = readFile(path, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as PiConfig) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Read shortcuts from the global Pi keybindings JSON.
 * Uses the field `pi-gpt-fast-mode`. Missing or invalid config falls back to ctrl+alt+f.
 * Set the field to false or null to disable the shortcut entirely.
 */
export function loadShortcuts(options: PiFileLoadOptions = {}): string[] {
  const readFile: ReadTextFile = options.readFile ?? ((path, encoding) => readFileSync(path, encoding));
  const parsed = readPiJson(resolveKeybindingsPath(options), readFile);
  return parsed ? normalizeShortcutSetting(parsed[KEYBINDING_FIELD]) : [DEFAULT_SHORTCUT];
}

function getFastModeConfig(settings: PiConfig | undefined): PiConfig {
  const config = settings?.[CONFIG_FIELD];
  return config && typeof config === "object" && !Array.isArray(config) ? (config as PiConfig) : {};
}

function readAllowedModels(config: PiConfig): string[] {
  return Array.isArray(config.allowedModels)
    ? config.allowedModels.filter((key): key is string => typeof key === "string")
    : [];
}

function loadFastModeSettings(options: PiFileLoadOptions = {}) {
  const readFile: ReadTextFile = options.readFile ?? ((path, encoding) => readFileSync(path, encoding));
  const config = getFastModeConfig(readPiJson(resolveSettingsPath(options), readFile));
  return { enabled: config.enabled === true, allowedModels: readAllowedModels(config) };
}

export function loadDefaultEnabled(options: PiFileLoadOptions = {}): boolean {
  return loadFastModeSettings(options).enabled;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function readSettingsForSave(path: string, readFile: ReadTextFile): PiConfig {
  let raw: string;
  try {
    raw = readFile(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return {};
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to parse settings file ${path}: ${reason}`);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Settings file ${path} must contain a JSON object.`);
  }

  return parsed as PiConfig;
}

function writeFileAtomically(path: string, data: string, writeFile: WriteTextFile): void {
  const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;

  try {
    writeFile(temporaryPath, data, "utf8");
    renameSync(temporaryPath, path);
  } finally {
    try {
      unlinkSync(temporaryPath);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
  }
}

function updateFastModeSettings(
  update: (config: PiConfig) => PiConfig,
  options: PiFileSaveOptions = {},
): PiConfig {
  const settingsPath = resolveSettingsPath(options);
  const readFile: ReadTextFile = options.readFile ?? ((path, encoding) => readFileSync(path, encoding));
  const writeFile: WriteTextFile = options.writeFile ?? ((path, data, encoding) => writeFileSync(path, data, encoding));

  mkdirSync(dirname(settingsPath), { recursive: true });
  const releaseLock = settingsLockfile.lockSync(settingsPath, { realpath: false });

  try {
    const parsed = readSettingsForSave(settingsPath, readFile);
    const config = update(getFastModeConfig(parsed));
    const nextSettings = { ...parsed, [CONFIG_FIELD]: config };
    writeFileAtomically(settingsPath, `${JSON.stringify(nextSettings, null, 2)}\n`, writeFile);
    return config;
  } finally {
    releaseLock();
  }
}

export function saveDefaultEnabled(enabled: boolean, options: PiFileSaveOptions = {}): void {
  updateFastModeSettings((config) => ({ ...config, enabled }), options);
}

function renderStatus(ctx: ExtensionContext, label: string): string {
  const { theme } = ctx.ui;
  if (!theme) return `[${label}]`;
  return `${theme.fg("dim", "[")}${theme.fg("warning", label)}${theme.fg("dim", "]")}`;
}

export default function fastModeExtension(pi: ExtensionAPI): void {
  let { enabled, allowedModels } = loadFastModeSettings();
  let compacting = false;

  function syncStatus(ctx: ExtensionContext): void {
    const label = isSupportedModel(ctx.model, allowedModels) ? "fast" : "fast(unsupported)";
    ctx.ui.setStatus(STATUS_ID, enabled ? renderStatus(ctx, label) : undefined);
  }

  function toggle(ctx: ExtensionContext): void {
    const nextEnabled = !enabled;

    try {
      saveDefaultEnabled(nextEnabled);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(`Unable to save GPT Fast mode state: ${reason}`, "error");
      return;
    }

    enabled = nextEnabled;
    syncStatus(ctx);
    if (!enabled) {
      ctx.ui.notify("GPT Fast mode disabled.", "info");
    } else if (isSupportedModel(ctx.model, allowedModels)) {
      ctx.ui.notify(`GPT Fast mode enabled (service_tier: ${FAST_SERVICE_TIER}).`, "info");
    } else {
      const label = ctx.model ? modelKey(ctx.model) : "unknown model";
      ctx.ui.notify(`GPT Fast mode enabled, but ${label} is not supported.`, "warning");
    }
  }

  function allowCurrentModel(ctx: ExtensionContext): void {
    const { model } = ctx;
    if (!isOpenAiGpt(model)) {
      ctx.ui.notify("Select a GPT model from openai or openai-codex first.", "warning");
      return;
    }

    const key = modelKey(model);
    if (!isSupportedModel(model, allowedModels)) {
      try {
        const config = updateFastModeSettings((current) => ({
          ...current,
          allowedModels: [...new Set([...readAllowedModels(current), key])],
        }));
        allowedModels = readAllowedModels(config);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Unable to save GPT Fast mode support: ${reason}`, "error");
        return;
      }
    }

    syncStatus(ctx);
    ctx.ui.notify(`GPT Fast mode allowed for ${key}.`, "info");
  }

  pi.registerCommand("fast", {
    description: "Toggle GPT Fast mode, or use /fast allow for the current model",
    handler: async (args, ctx) => {
      switch (args.trim()) {
        case "":
          toggle(ctx);
          break;
        case "allow":
          allowCurrentModel(ctx);
          break;
        default:
          ctx.ui.notify("Usage: /fast or /fast allow", "warning");
      }
    },
  });

  for (const shortcut of loadShortcuts()) {
    pi.registerShortcut(shortcut as Parameters<ExtensionAPI["registerShortcut"]>[0], {
      description: "Toggle GPT Fast mode",
      handler: async (ctx) => {
        toggle(ctx);
      },
    });
  }

  pi.on("session_start", (_event, ctx) => {
    compacting = false;
    ({ enabled, allowedModels } = loadFastModeSettings());
    syncStatus(ctx);
  });

  pi.on("model_select", (_event, ctx) => {
    syncStatus(ctx);
  });

  pi.on("session_shutdown", (_event, ctx) => {
    compacting = false;
    ctx.ui.setStatus(STATUS_ID, undefined);
  });

  pi.on("session_before_compact", () => {
    compacting = true;
  });

  pi.on("session_compact", () => {
    compacting = false;
  });

  pi.on("session_compact_failed", () => {
    compacting = false;
  });

  pi.on("before_provider_request", (event, ctx) => {
    if (!enabled || compacting) return undefined;
    if (!shouldApplyFastMode(ctx.model, event.payload, allowedModels)) return undefined;
    return withFastServiceTier(event.payload);
  });
}
