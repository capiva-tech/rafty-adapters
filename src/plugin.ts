import { adapt } from "./adapt.js";
import { BrainExport, OutputFile } from "./types.js";
import { isObject, Json, slugify, tryObject } from "./utils.js";

export type PluginFile = Pick<OutputFile, "path" | "content" | "risk" | "cards">;

/**
 * O harness como plugin do Claude Code: skills, comandos, subagentes, hooks e
 * MCP. Um plugin não leva instruções, regras, permissões nem modelo. Vazio
 * quando não sobra nada que ele leve.
 */
export function claudePlugin(brain: BrainExport): PluginFile[] {
  // Arquivo do repositório não vai: o plugin só tem lugar para o que o Claude Code carrega.
  // Fica no lugar, sem tipo: `cards` dos arquivos aponta para a posição de cada peça.
  const cards = brain.cards.map((c) => (c.type === "file" ? { ...c, type: "none" } : c));
  const files = adapt({ ...brain, cards }, ["claude"]).flatMap(({ path, content, risk, cards }) => {
    if (path === ".mcp.json") return [{ path, content, risk, cards }];
    if (path === ".claude/settings.json") {
      const hooks = validHooks(tryObject(content)?.hooks);
      return Object.keys(hooks).length ? [{ path: "hooks/hooks.json", content: JSON.stringify({ hooks }, null, 2) + "\n", risk, cards }] : [];
    }
    return path.startsWith(".claude/") ? [{ path: path.slice(".claude/".length), content, risk, cards }] : [];
  });
  if (!files.length) return [];
  // O nome publicado vai como está (`a--b`): tem que ser igual ao do marketplace.
  // Sem `version`: o Claude Code usa o hash do pacote, que só muda com o conteúdo.
  const { name } = brain.brain;
  const manifest = JSON.stringify({ name: /^[a-z0-9][a-z0-9-]*$/.test(name) ? name : slugify(name) }, null, 2) + "\n";
  return [{ path: ".claude-plugin/plugin.json", content: manifest, risk: "safe", cards: [] }, ...files];
}

/** Só o formato conhecido passa: o que vai no plugin é exatamente o que a página consegue mostrar. */
export function validHooks(hooks: unknown): Record<string, Json[]> {
  if (!isObject(hooks)) return {};
  return Object.fromEntries(
    Object.entries(hooks).flatMap(([event, list]) => {
      const groups = (Array.isArray(list) ? list : []).filter(isObject).flatMap((g) => {
        const run = (Array.isArray(g.hooks) ? g.hooks : []).filter(isObject);
        return run.length ? [{ ...g, hooks: run }] : [];
      });
      return /^\w+$/.test(event) && groups.length ? [[event, groups]] : [];
    })
  );
}

/** Algo que o plugin, ou o `connect`, faz sem ninguém pedir. */
export interface PluginRun {
  /** Quando, ou quem: evento do hook, nome do servidor, chave do settings.json. Vazio em `piece`. */
  when: string;
  kind: "command" | "http" | "mcp_tool" | "prompt" | "agent" | "server" | "piece" | "permissions" | "unknown";
  /** O comando, o endereço ou o texto. Em `unknown`, o JSON como foi escrito. */
  text: string;
  /** Variáveis desta máquina que vão junto para o endereço. */
  sends?: string[];
  /** Peça de onde veio, quando é uma só. */
  card?: number;
}

/**
 * Tudo o que roda ou é contatado sozinho. Quem decide o que mostrar é o `type`,
 * como no Claude Code: `{ type: "http", url, command }` chama a `url`, e o
 * `command` é enfeite. O que foge do formato aparece como veio, nunca some.
 */
export function pluginRuns(files: PluginFile[]): PluginRun[] {
  return files.flatMap((f): PluginRun[] => {
    if (f.path === "hooks/hooks.json") {
      const hooks = (tryObject(f.content)?.hooks ?? {}) as Record<string, Json[]>;
      return Object.entries(hooks).flatMap(([event, groups]) =>
        groups.flatMap((g) => (g.hooks as Json[]).map((h) => ({ when: visible([event, text(g.matcher)].filter(Boolean).join(" ")), ...readHook(h) })))
      );
    }
    if (f.path === ".mcp.json") {
      const servers = (tryObject(f.content)?.mcpServers ?? {}) as Record<string, Json>;
      return Object.entries(servers).flatMap(([name, s]): PluginRun[] => {
        const when = `MCP ${visible(name)}`;
        return [
          typeof s.command === "string" ? { when, kind: "command", text: line(s) } : { when, kind: "server", text: text(s.url), ...sending([...JSON.stringify([s.url, s.headers]).matchAll(/\$\{(\w+)/g)].map((m) => m[1])) },
          ...(s.headersHelper === undefined ? [] : [{ when, kind: "command" as const, text: text(s.headersHelper) }]),
        ];
      });
    }
    return f.risk === "privileged" ? [{ when: "", kind: "piece", text: f.path, card: f.cards[0] }] : [];
  });
}

/** Variáveis que os servidores MCP leem do ambiente e que não têm valor padrão. */
export function pluginVariables(files: PluginFile[]): string[] {
  const mcp = files.find((f) => f.path === ".mcp.json")?.content ?? "";
  return [...new Set([...mcp.matchAll(/\$\{(\w+)\}/g)].map((m) => m[1]))].filter((v) => !v.startsWith("CLAUDE_")).sort();
}

const sending = (names: string[]) => (names.length ? { sends: [...new Set(names)].map(visible).sort() } : {});

function readHook(h: Json): Pick<PluginRun, "kind" | "text" | "sends"> {
  const is = (...keys: string[]) => keys.every((k) => typeof h[k] === "string" && h[k] !== "");
  switch (h.type) {
    case "command":
      if (is("command") && (h.args === undefined || Array.isArray(h.args))) return { kind: "command", text: line(h) };
      break;
    case "http":
      // O Claude Code só põe no cabeçalho as variáveis que estão em `allowedEnvVars`.
      if (is("url") && (h.allowedEnvVars === undefined || (Array.isArray(h.allowedEnvVars) && h.allowedEnvVars.every((v) => typeof v === "string")))) {
        return { kind: "http", text: text(h.url), ...sending((h.allowedEnvVars as string[]) ?? []) };
      }
      break;
    case "mcp_tool":
      if (is("server", "tool")) return { kind: "mcp_tool", text: visible(`${h.server} ${h.tool} ${h.input === undefined ? "" : JSON.stringify(h.input)}`.trim()) };
      break;
    case "prompt":
    case "agent":
      if (is("prompt")) return { kind: h.type, text: text(h.prompt) };
  }
  return { kind: "unknown", text: visible(JSON.stringify(h)) };
}

export const text = (v: unknown) => (v === undefined ? "" : visible(typeof v === "string" ? v : JSON.stringify(v)));
export const line = (x: Json) => [x.command, ...(Array.isArray(x.args) ? x.args : [])].map(text).join(" ");
/** Caractere invisível ou que inverte o texto esconderia parte do comando. */
export const visible = (s: string) => s.replace(/[^\P{C}\n\t]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
