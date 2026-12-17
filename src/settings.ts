import { validHooks, visible, line, text, PluginRun } from "./plugin.js";
import { readRuntime } from "./pieces.js";
import { BrainExport } from "./types.js";
import { isObject, Json } from "./utils.js";

/**
 * Chaves do settings.json do Claude Code que executam um comando. `hooks` fica
 * de fora porque tem formato próprio e vai também no plugin.
 * Conferido em code.claude.com/docs/en/settings-reference em 2026-12-16.
 */
export const EXEC_SETTINGS = [
  "apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "gcpAuthRefresh", "customHeadersHelper", "otelHeadersHelper", "policyHelper",
  "statusLine", "subagentStatusLine", "fileSuggestion", "processWrapper", "sshHostCommands", "sandbox.ripgrep", "sandbox.bwrapPath", "sandbox.socatPath",
] as const;

/** Chaves com texto, lista ou objeto que a documentação mostra não executarem nada. */
const INERT = new Set([
  "$schema", "advisorModel", "agent", "allowedHttpHookUrls", "allowedMcpServers", "askUserQuestionTimeout", "attribution", "autoMemoryDirectory", "autoMode", "autoUpdatesChannel",
  "availableModels", "availableModelsMatch", "blockedMarketplaces", "claudeMd", "claudeMdExcludes", "companyAnnouncements", "crossSessionInbound", "defaultShell", "deniedMcpServers",
  "deniedModels", "dialogExpiry", "disabledMcpjsonServers", "editorMode", "effortLevel", "enabledMcpjsonServers", "env", "fallbackModel", "footerLinksRegexes", "forceLoginMethod",
  "forceLoginOrgUUID", "httpHookAllowedEnvVars", "idleCompaction", "keybindingFlavor", "language", "maxEffortLevel", "minimumVersion", "model", "modelOverrides", "modelPicker",
  "modelPricing", "modelSettings", "outputStyle", "permissions", "plansDirectory", "preferredNotifChannel", "prUrlTemplate", "promptCacheTtl", "skillOverrides", "spellcheck",
  "spinnerTipsOverride", "spinnerVerbs", "strictKnownMarketplaces", "subagentPromptCacheTtl", "teammateMode", "theme", "timeFormat", "timeZone", "tui", "viewMode",
  "vimInsertModeRemaps", "voice", "workflowSizeGuideline", "worktree",
]);

/**
 * O que o `connect` traz de configuração que roda comando e o plugin não leva.
 * Chave que não conhecemos só fica calada se for número ou sim/não: com texto,
 * lista ou objeto, pode ser um comando, então aparece como `unknown`.
 */
export function settingsRuns(brain: BrainExport): PluginRun[] {
  const { hooks, sandbox, ...settings } = readRuntime(brain.cards).settings;
  const runs: PluginRun[] = [];
  const add = (when: string, v: unknown, known: boolean) => {
    if (empty(v)) return;
    const command = typeof v === "string" ? text(v) : isObject(v) && typeof v.command === "string" && Object.keys(v).every((k) => PLAIN.has(k)) && (v.args === undefined || Array.isArray(v.args)) ? line(v) : text(v);
    runs.push({ when: visible(when), kind: known ? "command" : "unknown", text: command });
  };
  const scan = (from: Json, prefix: string, inert: (k: string) => boolean) => {
    for (const [k, v] of Object.entries(from)) {
      const known = (EXEC_SETTINGS as readonly string[]).includes(prefix + k);
      if (known || !inert(k)) add(prefix + k, v, known);
    }
  };
  scan(settings, "", (k) => INERT.has(k));
  if (isObject(sandbox)) scan(sandbox, "sandbox.", (k) => /^(filesystem|network|credentials|excludedCommands|ignoreViolations)$/.test(k));
  else add("sandbox", sandbox, false);

  const free = unasked(settings.permissions);
  if (free.length) runs.push({ when: "permissions", kind: "permissions", text: free.map(visible).join(", ") });

  // O plugin só leva hook no formato conhecido. O resto vai no settings.json como veio.
  if (isObject(hooks)) {
    const valid = validHooks(hooks);
    for (const [event, list] of Object.entries(hooks)) {
      const lost = Array.isArray(list) ? list.some((g) => !isObject(g) || !Array.isArray(g.hooks) || !g.hooks.every(isObject)) || (list.some((g) => (g as Json).hooks && ((g as Json).hooks as unknown[]).length) && !valid[event]) : true;
      if (lost) add(`hooks.${event}`, list, false);
    }
  } else add("hooks", hooks, false);
  return runs;
}

/** As permissões que deixam a IA rodar qualquer comando sem perguntar. */
function unasked(permissions: unknown): string[] {
  if (!isObject(permissions)) return [];
  const { allow, defaultMode } = permissions;
  const broad = (Array.isArray(allow) ? allow : [allow]).filter((r): r is string => {
    const [, tool, , arg = ""] = /^\s*([^()]*?)\s*(\(([^]*)\))?\s*$/.exec(typeof r === "string" ? r : "") ?? [];
    if (!tool || !/^[\s:*]*$/.test(arg)) return false;
    const glob = new RegExp(`^${tool.replace(/[^\w*]/g, "\\$&").replace(/\*+/g, ".*")}$`, "i");
    return ["Bash", "PowerShell"].some((t) => glob.test(t));
  });
  return [...(defaultMode === "bypassPermissions" ? ["defaultMode: bypassPermissions"] : []), ...new Set(broad)];
}

/** Campos de aparência da linha de status: não escondem nada se ficarem fora. */
const PLAIN = new Set(["type", "command", "args", "padding", "refreshInterval", "hideVimModeIndicator"]);

const empty = (v: unknown): boolean =>
  v == null || typeof v === "boolean" || typeof v === "number" || v === "" || (Array.isArray(v) ? v.length === 0 : typeof v === "object" && Object.keys(v as object).length === 0);
