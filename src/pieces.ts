import { BrainCard } from "./types.js";
import { isObject, Json, slugify, splitFrontmatter, tryObject } from "./utils.js";

/** Uma peça e o lugar dela em `cards`, para saber de onde cada arquivo veio. */
export interface Piece {
  card: BrainCard;
  index: number;
}

export function pieces(cards: BrainCard[], ...types: string[]): Piece[] {
  return cards.map((card, index) => ({ card, index })).filter((p) => types.includes(p.card.type));
}

/**
 * Nome de arquivo de cada peça, único dentro do grupo. Duas peças com o mesmo
 * título iriam para o mesmo caminho, e a segunda apagaria a primeira.
 */
export function uniqueNames(list: Piece[]): Map<number, string> {
  const names = new Map<number, string>();
  const used = new Set<string>();
  for (const { card, index } of list) {
    const base = slugify(card.title);
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}-${n}`;
    used.add(name);
    names.set(index, name);
  }
  return names;
}

/** A primeira frase do texto, para servir de descrição quando ninguém escreveu uma. */
function firstLine(body: string): string {
  const line = body.split("\n").find((l) => l.trim() && !/^\s*(#|```|---)/.test(l)) ?? "";
  return line.replace(/^\s*[-*\d.]+\s+/, "").trim().slice(0, 200);
}

export interface SkillPiece {
  description: string;
  body: string;
  /** Só roda quando a pessoa chama pelo nome. */
  manual: boolean;
}

export function readSkill(card: BrainCard): SkillPiece {
  const fm = splitFrontmatter(card.content);
  const body = fm ? fm.body : card.content;
  return {
    description: fm?.meta.description || [card.title, firstLine(body)].filter(Boolean).join(". "),
    body,
    manual: card.type === "prompt" || fm?.meta["disable-model-invocation"] === "true",
  };
}

export interface AgentPiece {
  description: string;
  prompt: string;
  /** Nomes do Claude Code. Vazio = sem limite de ferramentas. */
  tools: string[];
  model?: string;
}

export function readAgent(card: BrainCard): AgentPiece {
  const fm = splitFrontmatter(card.content);
  const spec: Json | null = fm ? { ...fm.meta, prompt: fm.body } : tryObject(card.content);
  const text = (k: string) => (typeof spec?.[k] === "string" ? (spec[k] as string).trim() : "");
  const tools = Array.isArray(spec?.tools) ? spec.tools.map(String) : text("tools").split(",");
  return {
    description: text("description") || card.title,
    prompt: spec ? text("prompt") : card.content.trim(),
    tools: tools.map((t) => t.trim()).filter(Boolean),
    model: text("model") || undefined,
  };
}

/** Ferramentas que não mudam nada: quem só tem estas pode rodar em modo leitura. */
const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch"]);
export const isReadOnly = (tools: string[]) => tools.length > 0 && tools.every((t) => READ_TOOLS.has(t));

/** De quem é o modelo: um nome de um fornecedor não serve na ferramenta do outro. */
export function modelVendor(model: string): "claude" | "openai" | "other" {
  if (/^(claude|sonnet|opus|haiku|fable|inherit)/i.test(model)) return "claude";
  if (/^(gpt|codex|o\d)/i.test(model)) return "openai";
  return "other";
}

export interface McpServer {
  name: string;
  cards: number[];
  /** stdio quando tem `command`, senão http. */
  command?: string;
  args: string[];
  env: Record<string, string>;
  url?: string;
  sse: boolean;
  headers: Record<string, string>;
  /** O que veio a mais (timeout, oauth…), que só o Claude Code entende. */
  extra: Json;
}

const strings = (v: unknown): Record<string, string> =>
  isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x).replace(/\$\{env:(\w+)\}/g, "${$1}")])) : {};

/**
 * Cada peça `mcp` é JSON: um mapa de servidores, um `{ mcpServers }`, ou a
 * definição de um só (que leva o título como nome). Variáveis ficam no formato
 * `${NOME}`; cada IA traduz para o seu.
 */
export function readMcp(cards: BrainCard[]): McpServer[] {
  const out = new Map<string, McpServer>();
  for (const { card, index } of pieces(cards, "mcp", "integration")) {
    const json = tryObject(card.content);
    if (!json) continue;
    const map = isObject(json.mcpServers) ? json.mcpServers : json;
    const single = typeof map.command === "string" || typeof map.url === "string";
    for (const [name, def] of Object.entries(single ? { [slugify(card.title)]: map } : map)) {
      if (!isObject(def)) continue;
      const { command, args, env, url, headers, type, transport, ...extra } = def;
      if (typeof command !== "string" && typeof url !== "string") continue;
      out.set(name, {
        name,
        cards: [index],
        command: typeof command === "string" ? command : undefined,
        args: Array.isArray(args) ? args.map(String) : [],
        env: strings(env),
        url: typeof url === "string" ? url : undefined,
        sse: type === "sse" || transport === "sse",
        headers: strings(headers),
        extra,
      });
    }
  }
  return [...out.values()];
}

/** Junta as peças `harness`: objetos se fundem, listas se somam, escalar: o último vence. */
export function readRuntime(cards: BrainCard[]): { settings: Json; cards: number[] } {
  let settings: Json = {};
  const used: number[] = [];
  for (const { card, index } of pieces(cards, "harness")) {
    const json = tryObject(card.content);
    if (!json) continue;
    settings = merge(settings, json);
    used.push(index);
  }
  return { settings, cards: used };
}

function merge(base: Json, add: Json): Json {
  const out = { ...base };
  for (const [k, v] of Object.entries(add)) {
    const cur = out[k];
    if (Array.isArray(v)) out[k] = [...new Set([...(Array.isArray(cur) ? cur : []), ...v])];
    else if (isObject(v)) out[k] = merge(isObject(cur) ? cur : {}, v);
    else out[k] = v;
  }
  return out;
}

export interface PermissionRule {
  raw: string;
  mode: "deny" | "ask";
  /** `run`: prefixo de comando. `read`/`edit`: padrão de caminho. */
  kind: "run" | "read" | "edit" | "other";
  value: string;
}

/**
 * Só o que RESTRINGE atravessa para as outras IAs. `allow` libera comando sem
 * perguntar, e cada ferramenta já decide isso com a pessoa que está nela.
 */
export function readLimits(settings: Json): PermissionRule[] {
  const perms = isObject(settings.permissions) ? settings.permissions : {};
  return (["deny", "ask"] as const).flatMap((mode) =>
    (Array.isArray(perms[mode]) ? perms[mode] : []).map(String).map((raw): PermissionRule => {
      const [, tool = "", arg = ""] = /^(\w+)\((.*)\)$/s.exec(raw.trim()) ?? [];
      if (tool === "Bash") return { raw, mode, kind: "run", value: arg.replace(/(:|\s)\*$/, "").trim() };
      if (tool === "Read" || tool === "Edit" || tool === "Write") {
        // No Claude Code, "//" é a raiz do disco e "./" é o próprio repositório.
        const value = arg.replace(/^\/\//, "/").replace(/^\.\//, "");
        return { raw, mode, kind: tool === "Read" ? "read" : "edit", value };
      }
      return { raw, mode, kind: "other", value: raw };
    })
  );
}

/** As palavras de um comando, se ele for um prefixo simples; null se tiver curinga ou shell. */
export function commandWords(command: string): string[] | null {
  return command && !/[*?"'`$|&;<>()\\]/.test(command) ? command.split(/\s+/) : null;
}
