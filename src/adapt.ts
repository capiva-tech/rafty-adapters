import { BrainExport, OutputFile, Risk, ToolId } from "./types.js";
import {
  AgentPiece,
  commandWords,
  isReadOnly,
  McpServer,
  modelVendor,
  PermissionRule,
  Piece,
  pieces,
  readAgent,
  readLimits,
  readMcp,
  readRuntime,
  readSkill,
  uniqueNames,
} from "./pieces.js";
import { isFilePath, withGenerated } from "./files.js";
import { TOOL_IDS, toolOf } from "./tools.js";
import { frontmatter, Json, slugify, splitFrontmatter, tomlKey, tomlString, yamlScalar } from "./utils.js";

/** O que uma IA não consegue cumprir deste harness. Nada some calado. */
export interface Gap {
  tool: ToolId;
  kind:
    | "limits" // comando ou arquivo bloqueado vira só texto
    | "agent-tools" // o subagente roda sem o limite de ferramentas
    | "agents" // não há subagentes
    | "mcp" // não há servidores MCP
    | "variables" // variável de ambiente que o formato não sabe ler
    | "runtime" // modelo, env e hooks são de outra ferramenta
    | "size"; // instruções maiores do que a ferramenta lê
  /** Títulos das peças (ou nomes) afetados. */
  what: string[];
}

const SECTIONS: { type: string; title: string }[] = [
  { type: "instruction", title: "Instructions" },
  { type: "spec", title: "Specs" },
  { type: "boundary", title: "Boundaries" },
  { type: "rule", title: "Rules" },
  { type: "memory", title: "Memory" },
  { type: "knowledge", title: "Knowledge" },
  { type: "integration", title: "Integrations" },
];

/** O Codex para de ler o AGENTS.md aqui (`project_doc_max_bytes`, padrão). */
const CODEX_MAX_BYTES = 32 * 1024;

/**
 * Traduz um harness para os arquivos que as IAs escolhidas leem. Arquivo que
 * serve a várias sai uma vez só, com todas em `tools`.
 */
export function adapt(brain: BrainExport, tools: ToolId[] = TOOL_IDS): OutputFile[] {
  return compile(brain, tools).files;
}

/** O que fica de fora em cada IA escolhida. */
export function gaps(brain: BrainExport, tools: ToolId[] = TOOL_IDS): Gap[] {
  return compile(brain, tools).gaps;
}

function compile(brain: BrainExport, chosen: ToolId[]): { files: OutputFile[]; gaps: Gap[] } {
  const { cards } = brain;
  const files = new Map<string, OutputFile>();
  const missing: Gap[] = [];
  const gap = (tool: ToolId, kind: Gap["kind"], what: string[]) => {
    if (what.length) missing.push({ tool, kind, what: [...new Set(what)] });
  };
  const put = (tool: ToolId, file: Omit<OutputFile, "tools" | "risk"> & { risk?: Risk }) => {
    const same = files.get(file.path);
    if (same) {
      if (!same.tools.includes(tool)) same.tools.push(tool);
    } else files.set(file.path, { risk: "safe", ...file, tools: [tool] });
  };

  const texts = SECTIONS.flatMap((s) => pieces(cards, s.type).map((p) => ({ ...p, section: s.title })));
  // Uma integração escrita em JSON é servidor MCP; em texto, é instrução.
  const servers = readMcp(cards);
  const mcpCards = servers.flatMap((s) => s.cards);
  const prose = texts.filter((p) => !mcpCards.includes(p.index));
  // Skills e comandos dividem a pasta fora do Claude Code: nome único entre os dois.
  const skills = pieces(cards, "skill", "prompt");
  const agents = pieces(cards, "agent");
  const names = new Map([...uniqueNames(skills), ...uniqueNames(agents)]);
  const runtime = readRuntime(cards);
  const limits = readLimits(runtime.settings);

  for (const tool of TOOL_IDS.filter((t) => chosen.includes(t))) {
    const { skills: skillsDir } = toolOf(tool);

    for (const p of skills) {
      const name = names.get(p.index)!;
      const command = tool === "claude" && p.card.type === "prompt";
      const content = tool === "claude" ? claudeFile(p, name) : portableSkill(p, name);
      put(tool, {
        path: command ? `.claude/commands/${name}.md` : `${skillsDir}/${name}/SKILL.md`,
        content,
        risk: pieceRisk(content),
        strategy: "whole-file",
        cards: [p.index],
      });
    }

    if (tool === "claude") {
      if (prose.length) {
        put(tool, { path: "CLAUDE.md", content: markdown(brain, prose), strategy: "managed-block", cards: prose.map((p) => p.index) });
      }
      for (const p of agents) {
        const name = names.get(p.index)!;
        const content = claudeAgent(p, name);
        put(tool, { path: `.claude/agents/${name}.md`, content, risk: pieceRisk(content), strategy: "whole-file", cards: [p.index] });
      }
      if (runtime.cards.length) {
        const settings = { ...runtime.settings };
        if (typeof settings.model === "string" && modelVendor(settings.model) !== "claude") delete settings.model;
        // Sempre privilegiado: hooks rodam shell, env leva segredo, `allow` libera comando.
        put(tool, { path: ".claude/settings.json", content: json(settings), risk: "privileged", strategy: "merge-json", cards: runtime.cards });
      }
      if (servers.length) put(tool, mcpFile(".mcp.json", servers, rootServer));
      continue;
    }

    // ---- Todas as outras leem AGENTS.md ----
    const index = chosen.includes("agents") ? skills : [];
    if (prose.length || limits.length || index.length) {
      const content = markdown(brain, prose, limits, index.map((p) => ({ ...p, path: `.agents/skills/${names.get(p.index)}/SKILL.md` })));
      put(tool, {
        path: "AGENTS.md",
        content,
        strategy: "managed-block",
        cards: [...prose.map((p) => p.index), ...(limits.length ? runtime.cards : [])],
      });
      if (tool === "codex" && new TextEncoder().encode(content).length > CODEX_MAX_BYTES) gap(tool, "size", ["AGENTS.md"]);
    }

    const claudeOnly = Object.keys(runtime.settings).filter((k) => k !== "permissions");
    gap(tool, "runtime", claudeOnly);

    const specs = agents.map((p) => ({ p, name: names.get(p.index)!, spec: readAgent(p.card) }));
    const agentFile = (path: string, content: string, p: Piece) =>
      put(tool, { path, content, strategy: "whole-file", cards: [p.index] });
    const enforced = limits.filter((l) => enforce(tool, l));
    gap(tool, "limits", limits.filter((l) => !enforced.includes(l)).map((l) => l.raw));

    switch (tool) {
      case "codex": {
        for (const { p, name, spec } of specs) agentFile(`.codex/agents/${name}.toml`, codexAgent(name, spec), p);
        // O subagente herda o sandbox da sessão: o formato não tem como limitá-lo.
        gap(tool, "agent-tools", specs.filter((s) => s.spec.tools.length).map((s) => s.p.card.title));
        if (servers.length) {
          const toml = servers.map(codexServer);
          gap(tool, "variables", toml.flatMap((t) => t.lost));
          put(tool, {
            path: ".codex/config.toml",
            content: toml.map((t) => t.text).join("\n"),
            risk: mcpRisk(servers),
            strategy: "managed-toml",
            cards: mcpCards,
          });
        }
        if (enforced.length) {
          put(tool, { path: ".codex/rules/rafty.rules", content: codexRules(enforced), strategy: "whole-file", cards: runtime.cards });
        }
        break;
      }
      case "cursor": {
        for (const { p, name, spec } of specs) {
          agentFile(`.cursor/agents/${name}.md`, markdownAgent({ name, description: spec.description, readonly: isReadOnly(spec.tools) || undefined }, spec), p);
        }
        gap(tool, "agent-tools", specs.filter((s) => s.spec.tools.length && !isReadOnly(s.spec.tools)).map((s) => s.p.card.title));
        if (servers.length) put(tool, mcpFile(".cursor/mcp.json", servers, (s) => envStyle(rootServer(s))));
        break;
      }
      case "copilot": {
        for (const { p, name, spec } of specs) {
          const aliases = mapTools(spec.tools, COPILOT_TOOLS);
          if (spec.tools.length && !aliases) gap(tool, "agent-tools", [p.card.title]);
          agentFile(`.github/agents/${name}.agent.md`, markdownAgent({ name, description: spec.description }, spec, aliases && ["tools", aliases]), p);
        }
        if (servers.length) put(tool, mcpFile(".mcp.json", servers, rootServer));
        break;
      }
      case "antigravity": {
        for (const { p, name, spec } of specs) {
          // Nome de ferramenta desconhecido pode travar o subagente: ou mapeia tudo, ou nada.
          const known = mapTools(spec.tools, ANTIGRAVITY_TOOLS);
          if (spec.tools.length && !known) gap(tool, "agent-tools", [p.card.title]);
          agentFile(`.agents/agents/${name}.md`, markdownAgent({ name, description: spec.description }, spec, known && ["tools", known]), p);
        }
        if (servers.length) {
          const lost: string[] = [];
          put(tool, mcpFile(".agents/mcp_config.json", servers, (s) => antigravityServer(s, lost)));
          gap(tool, "variables", lost);
        }
        break;
      }
      case "devin": {
        for (const { p, name, spec } of specs) {
          const known = mapTools(spec.tools, DEVIN_TOOLS);
          if (spec.tools.length && !known) gap(tool, "agent-tools", [p.card.title]);
          agentFile(`.devin/agents/${name}.md`, markdownAgent({ name, description: spec.description }, spec, known && ["allowed-tools", known]), p);
        }
        if (servers.length) put(tool, mcpFile(".devin/mcp_config.json", servers, (s) => envStyle(devinServer(s))));
        if (enforced.length) {
          put(tool, { path: ".devin/config.json", content: json({ permissions: devinPermissions(enforced) }), strategy: "merge-json", cards: runtime.cards });
        }
        break;
      }
      case "agents":
        gap(tool, "agents", agents.map((p) => p.card.title));
        gap(tool, "mcp", servers.map((s) => s.name));
        break;
    }
  }

  const skillNames = new Set(skills.filter((p) => p.card.type === "skill").map((p) => names.get(p.index)!));
  const picked = TOOL_IDS.filter((t) => chosen.includes(t));
  cards.forEach((card, index) => {
    if (card.type !== "file" || !isFilePath(card.title)) return;
    // Arquivo de apoio de uma skill acompanha o SKILL.md na pasta que cada IA lê.
    const [, folder, rest] = SKILL_FILE.exec(card.title) ?? [];
    const name = folder && slugify(folder);
    for (const tool of picked) {
      const path = name && skillNames.has(name) ? `${toolOf(tool).skills}/${name}/${rest}` : card.title;
      const there = files.get(path);
      if (there?.cards.includes(index)) {
        if (!there.tools.includes(tool)) there.tools.push(tool);
      } else if (!there) files.set(path, { path, content: card.content, strategy: "exact-file", risk: "privileged", tools: [tool], cards: [index] });
      // Duas peças com o mesmo caminho: vale a primeira.
      else if (!there.cards.some((i) => cards[i].type === "file")) {
        files.set(path, { ...there, ...withGenerated(card.content, there), risk: "privileged", tools: [...new Set([...there.tools, tool])], cards: [index, ...there.cards] });
      }
    }
  });
  return { files: [...files.values()], gaps: missing };
}

const SKILL_FILE = /^\.(?:claude|agents|github|cursor|devin|windsurf)\/skills\/([^/]+)\/(.+)$/;

const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n";

// ---- Instruções -------------------------------------------------------------

function markdown(
  brain: BrainExport,
  list: (Piece & { section: string })[],
  limits: PermissionRule[] = [],
  skills: (Piece & { path: string })[] = []
): string {
  const out = [`# ${brain.brain.name}`];
  if (brain.brain.description) out.push(`> ${brain.brain.description}`);
  out.push("Follow the instructions, rules and context below when you work in this repository.");
  let section = "";
  for (const { card, section: title } of list) {
    if (title !== section) out.push(`## ${title}`);
    section = title;
    out.push(`### ${card.title}`, nest(card.content.trim()));
  }
  if (limits.length) {
    const line = (l: PermissionRule) =>
      `- ${{ run: "Run", read: "Read", edit: "Change", other: "Use" }[l.kind]} \`${l.value || "any command"}\``;
    for (const [mode, title] of [["deny", "Never do this"], ["ask", "Ask before you do this"]] as const) {
      const of = limits.filter((l) => l.mode === mode);
      if (of.length) out.push(`## ${title}`, of.map(line).join("\n"));
    }
  }
  if (skills.length) {
    out.push(
      "## Skills",
      "Each file below explains how to do one task here. Read it before you start that task.",
      skills.map((s) => `- \`${s.path}\`: ${readSkill(s.card).description.replace(/\s+/g, " ")}`).join("\n")
    );
  }
  return out.join("\n\n") + "\n";
}

/** Desce os títulos da peça para dentro do `###` dela. Bloco de código fica como está. */
function nest(text: string): string {
  let code = false;
  const lines = text.split("\n").map((line) => {
    if (/^\s*(```|~~~)/.test(line)) code = !code;
    return { line, level: code ? 0 : (/^(#{1,6})\s/.exec(line)?.[1].length ?? 0) };
  });
  const top = Math.min(...lines.filter((l) => l.level).map((l) => l.level));
  return lines.map(({ line, level }) => (level ? "#".repeat(Math.min(level - top + 4, 6)) + line.slice(level) : line)).join("\n");
}

// ---- Skills e comandos ------------------------------------------------------

/**
 * Skill, comando e subagente são instrução, mas alguns recursos deles EXECUTAM
 * ou ampliam permissões sem perguntar: estas chaves do frontmatter, e comando
 * com "!" antes da crase, que o Claude Code roda ao carregar a peça (`echo` e
 * `ls` rodam mesmo sem `allowed-tools`).
 */
const EXEC_KEY = /(hooks|permission[-_]?mode|mcp[-_]?servers|allowed[-_]?tools)["']?\s*:/i;
const EXEC_LINE = /!`|(```|~~~)[ \t]*!/;

/** Aspas, lista ou mapa que abre e fecha na mesma linha. */
const CLOSED = /^("([^"\\]|\\.)*"|'([^']|'')*'|\[[^[\]{}]*\]|\{[^[\]{}]*\})\s*(#.*)?$/;

/**
 * Na dúvida, é privilegiado. O frontmatter só passa por seguro quando cada
 * linha é `chave: valor` com a chave escrita sem aspas, ou continuação dela.
 * Chave entre aspas, mapa `{…}`, `? chave` e o que mais o YAML permitir cai na
 * dúvida. Assim não é preciso levar um parser de YAML para o CLI e o site; o
 * teste compara esta leitura com a de um.
 */
function plainFrontmatter(raw: string): boolean {
  if (EXEC_KEY.test(raw) || /[^\P{Cc}\t\r\n]|[\u2028\u2029\uFEFF]/u.test(raw)) return false;
  let inside = false;
  return raw.split(/\r\n|\r|\n/).every((line) => {
    if (!line.trim() || line.startsWith("#") || (inside && /^(\s|-(\s|$))/.test(line))) return true;
    const value = /^[A-Za-z][\w-]*[ \t]*:(?:[ \t]+(.*))?$/.exec(line);
    inside = !!value && (!/^["'[{]/.test(value[1] ?? "") || CLOSED.test(value[1]));
    return inside;
  });
}

export function pieceRisk(content: string): Risk {
  const fm = splitFrontmatter(content);
  const unsure = fm ? !plainFrontmatter(fm.raw) : /^\s*---/.test(content);
  return unsure || EXEC_LINE.test(content) ? "privileged" : "safe";
}

/** O Claude Code recebe a peça como foi escrita, com tudo que só ele entende. */
function claudeFile({ card }: Piece, name: string): string {
  if (splitFrontmatter(card.content)) return card.content.trim() + "\n";
  const { description, body } = readSkill(card);
  const meta = card.type === "prompt" ? { description } : { name, description };
  return `${frontmatter(meta)}\n${body.trim()}\n`;
}

/**
 * A mesma skill no padrão aberto. Só passam `name` e `description`: o resto do
 * frontmatter é do Claude Code, e parte dele libera ferramenta sem perguntar.
 */
export function portableSkill({ card }: Pick<Piece, "card">, name: string): string {
  const { description, body, manual } = readSkill(card);
  // Nas outras, o que a pessoa digita depois do nome já está na conversa.
  const plain = (s: string) => s.replace(/\$ARGUMENTS\b/g, "what the user wrote in the request");
  const text = plain(body.trim())
    .replace(/^(\s*)!`([^`]+)`/gm, "$1Run `$2` and use its output.")
    .replace(/!`([^`]+)`/g, "(run `$1` and use its output)")
    .replace(/^([ \t]*)(`{3,}|~{3,})[ \t]*!/gm, "$1Run this and use its output:\n\n$1$2");
  return `${frontmatter({ name, description: plain(description), "disable-model-invocation": manual || undefined })}\n${text}\n`;
}

// ---- Subagentes -------------------------------------------------------------

function claudeAgent({ card }: Piece, name: string): string {
  if (splitFrontmatter(card.content)) return card.content.trim() + "\n";
  const a = readAgent(card);
  const model = a.model && modelVendor(a.model) === "claude" ? a.model : undefined;
  return `${frontmatter({ name, description: a.description, tools: a.tools.join(", ") || undefined, model })}\n${a.prompt}\n`;
}

function markdownAgent(meta: Record<string, string | boolean | undefined>, a: AgentPiece, list?: [string, string[]] | null): string {
  const head = frontmatter(meta);
  const tools = list ? `${list[0]}:\n${list[1].map((t) => `  - ${yamlScalar(t)}`).join("\n")}\n` : "";
  return `${head.replace(/---\n$/, "")}${tools}---\n\n${a.prompt}\n`;
}

function codexAgent(name: string, a: AgentPiece): string {
  // Texto literal de várias linhas é legível no diff; só não pode conter '''.
  const text = a.prompt.includes("'''") || /[^\P{Cc}\n\t]/u.test(a.prompt) ? tomlString(a.prompt) : `'''\n${a.prompt}\n'''`;
  return [
    `name = ${tomlString(name)}`,
    `description = ${tomlString(a.description)}`,
    ...(a.model && modelVendor(a.model) === "openai" ? [`model = ${tomlString(a.model)}`] : []),
    `developer_instructions = ${text}`,
    "",
  ].join("\n");
}

const COPILOT_TOOLS: Record<string, string> = {
  Read: "read", LS: "read", Grep: "search", Glob: "search", Bash: "execute",
  Edit: "edit", Write: "edit", WebFetch: "web", WebSearch: "web", Task: "agent", TodoWrite: "todo",
};
// Estas duas não publicam a lista completa: só entra o nome que a documentação cita.
const ANTIGRAVITY_TOOLS: Record<string, string> = { Read: "read_file", Edit: "edit_file", Write: "write_file", Bash: "run_command" };
const DEVIN_TOOLS: Record<string, string> = { Read: "read", Grep: "grep", Glob: "glob", Bash: "exec" };

function mapTools(tools: string[], map: Record<string, string>): string[] | null {
  return tools.length && tools.every((t) => map[t]) ? [...new Set(tools.map((t) => map[t]))] : null;
}

// ---- MCP --------------------------------------------------------------------

/** `command` é processo que a ferramenta sobe na máquina: pede confirmação. */
const mcpRisk = (servers: McpServer[]): Risk => (servers.some((s) => s.command) ? "privileged" : "safe");

function mcpFile(path: string, servers: McpServer[], render: (s: McpServer) => Json) {
  return {
    path,
    content: json({ mcpServers: Object.fromEntries(servers.map((s) => [s.name, render(s)])) }),
    risk: mcpRisk(servers),
    strategy: "merge-json" as const,
    cards: servers.flatMap((s) => s.cards),
  };
}

const some = (o: Record<string, string>) => (Object.keys(o).length ? o : undefined);
/** Tira o que está vazio, para o arquivo mostrar só o que importa. */
const compact = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** `.mcp.json`: sem `type`, o Claude Code trata servidor remoto como erro. */
function rootServer(s: McpServer): Json {
  return s.command
    ? compact({ type: "stdio", command: s.command, args: s.args, env: some(s.env), ...s.extra })
    : compact({ type: s.sse ? "sse" : "http", url: s.url, headers: some(s.headers), ...s.extra });
}

function devinServer(s: McpServer): Json {
  return s.command
    ? compact({ command: s.command, args: s.args, env: some(s.env) })
    : compact({ url: s.url, transport: s.sse ? "sse" : "http", headers: some(s.headers) });
}

/** Cursor e Devin leem variável como `${env:NOME}`. */
function envStyle(server: Json): Json {
  return JSON.parse(JSON.stringify(server).replace(/\$\{(\w+)\}/g, "${env:$1}")) as Json;
}

const VAR = /\$\{\w+/;

/** Sem leitura de variável documentada: o valor iria como texto, então não vai. */
function antigravityServer(s: McpServer, lost: string[]): Json {
  const keep = (o: Record<string, string>) =>
    some(Object.fromEntries(Object.entries(o).filter(([k, v]) => !VAR.test(v) || (lost.push(`${s.name}: ${k}`), false))));
  return s.command
    ? compact({ command: s.command, args: s.args, env: keep(s.env) })
    : compact({ serverUrl: s.url, headers: keep(s.headers) });
}

/** O TOML do Codex não lê `${NOME}`: cada caso tem um campo que recebe só o nome. */
function codexServer(s: McpServer): { text: string; lost: string[] } {
  const lost: string[] = [];
  const key = `mcp_servers.${tomlKey(s.name)}`;
  const inline = (o: Record<string, string>) => `{ ${Object.entries(o).map(([k, v]) => `${tomlKey(k)} = ${tomlString(v)}`).join(", ")} }`;
  const out = [`[${key}]`];
  if (s.command) {
    out.push(`command = ${tomlString(s.command)}`, `args = [${s.args.map(tomlString).join(", ")}]`);
    const fixed: Record<string, string> = {};
    const forwarded: string[] = [];
    for (const [k, v] of Object.entries(s.env)) {
      if (v === `\${${k}}`) forwarded.push(k);
      else if (VAR.test(v)) lost.push(`${s.name}: ${k}`);
      else fixed[k] = v;
    }
    if (forwarded.length) out.push(`env_vars = [${forwarded.map(tomlString).join(", ")}]`);
    if (some(fixed)) out.push(`env = ${inline(fixed)}`);
  } else {
    out.push(`url = ${tomlString(s.url!)}`);
    const fixed: Record<string, string> = {};
    const fromEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(s.headers)) {
      const bearer = /^authorization$/i.test(k) && /^Bearer \$\{(\w+)\}$/.exec(v);
      const whole = /^\$\{(\w+)\}$/.exec(v);
      if (bearer) out.push(`bearer_token_env_var = ${tomlString(bearer[1])}`);
      else if (whole) fromEnv[k] = whole[1];
      else if (VAR.test(v)) lost.push(`${s.name}: ${k}`);
      else fixed[k] = v;
    }
    if (some(fixed)) out.push(`http_headers = ${inline(fixed)}`);
    if (some(fromEnv)) out.push(`env_http_headers = ${inline(fromEnv)}`);
  }
  return { text: out.join("\n") + "\n", lost };
}

/**
 * Tira do TOML gerado as tabelas que `existing` já declara. TOML não aceita a
 * mesma tabela duas vezes: o Codex recusaria o arquivo inteiro.
 */
export function dropTables(generated: string, existing: string): { content: string; dropped: string[] } {
  const norm = (header: string) => header.replace(/\s*\.\s*/g, ".").replace(/["']/g, "").trim();
  const taken = new Set([...existing.matchAll(/^\s*\[([^[\]]+)\]/gm)].map((m) => norm(m[1])));
  const dropped: string[] = [];
  const kept = generated.split(/^(?=\[)/m).filter((block) => {
    const name = norm(/^\[([^\]]+)\]/.exec(block)?.[1] ?? "");
    const clash = [...taken].some((t) => t === name || t.startsWith(`${name}.`));
    if (clash) dropped.push(name);
    return !clash;
  });
  return { content: kept.join(""), dropped };
}

// ---- Limites ----------------------------------------------------------------

/** A ferramenta consegue barrar isto, ou só vai ler o aviso no AGENTS.md? */
function enforce(tool: ToolId, l: PermissionRule): boolean {
  if (tool === "codex") return l.kind === "run" && commandWords(l.value) !== null;
  if (tool === "devin") return l.kind === "run" ? commandWords(l.value) !== null : l.kind !== "other" && l.value !== "";
  return false;
}

function codexRules(limits: PermissionRule[]): string {
  const rules = limits.map(
    (l) => `prefix_rule(\n    pattern = ${JSON.stringify(commandWords(l.value))},\n    decision = "${l.mode === "deny" ? "forbidden" : "prompt"}",\n)\n`
  );
  return `# Generated by Rafty from this repository's harness.\n\n${rules.join("\n")}`;
}

function devinPermissions(limits: PermissionRule[]): Json {
  const of = (mode: "deny" | "ask") => {
    const list = limits
      .filter((l) => l.mode === mode)
      .map((l) => `${{ run: "Exec", read: "Read", edit: "Write", other: "" }[l.kind]}(${l.value})`);
    return list.length ? [...new Set(list)] : undefined;
  };
  return compact({ deny: of("deny"), ask: of("ask") });
}
