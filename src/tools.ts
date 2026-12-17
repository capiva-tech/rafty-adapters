import { ToolId } from "./types.js";

export interface Tool {
  id: ToolId;
  label: string;
  /** O que, existindo no repositório, mostra que a ferramenta é usada nele. */
  repo: string[];
  /** Pastas em `~` que a ferramenta cria quando está instalada. */
  home: string[];
  /** Onde ela procura skills. */
  skills: string;
  /** Como chamar uma skill pelo nome. */
  call: string;
}

const AGENTS_SKILLS = ".agents/skills";

/**
 * Formatos conferidos na documentação de cada ferramenta em 2026-12-16. Todas,
 * menos o Claude Code, leem `AGENTS.md`; o resto do setup tem um lugar em cada.
 */
export const TOOLS: Tool[] = [
  {
    id: "claude",
    label: "Claude Code",
    repo: ["CLAUDE.md", ".claude"],
    home: [".claude"],
    skills: ".claude/skills",
    call: "/",
  },
  { id: "codex", label: "Codex", repo: [".codex"], home: [".codex"], skills: AGENTS_SKILLS, call: "$" },
  { id: "cursor", label: "Cursor", repo: [".cursor", ".cursorrules"], home: [".cursor"], skills: AGENTS_SKILLS, call: "/" },
  {
    id: "copilot",
    label: "GitHub Copilot",
    repo: [".github/copilot-instructions.md", ".github/skills", ".github/agents", ".github/instructions"],
    home: [".copilot"],
    skills: ".github/skills",
    call: "/",
  },
  {
    // Substituiu o Gemini CLI, e continua lendo o que ele deixou.
    id: "antigravity",
    label: "Antigravity",
    repo: ["GEMINI.md", ".gemini", ".agents/mcp_config.json", ".agents/rules"],
    home: [".gemini", ".antigravity"],
    skills: AGENTS_SKILLS,
    call: "/",
  },
  {
    // O antigo Windsurf.
    id: "devin",
    label: "Devin (Windsurf)",
    repo: [".devin", ".windsurf", ".windsurfrules"],
    home: [".codeium/windsurf", ".config/devin"],
    skills: AGENTS_SKILLS,
    call: "/",
  },
  { id: "agents", label: "Any tool that reads AGENTS.md", repo: ["AGENTS.md"], home: [], skills: AGENTS_SKILLS, call: "" },
];

export const TOOL_IDS = TOOLS.map((t) => t.id);

export const toolOf = (id: ToolId): Tool => TOOLS.find((t) => t.id === id)!;

/**
 * As ferramentas em uso, pelo que existe no repositório ou na máquina.
 * `AGENTS.md` sozinho não diz qual é, então só conta se nada mais contou.
 */
export function detectTools(inRepo: (path: string) => boolean, inHome: (path: string) => boolean): ToolId[] {
  const found = TOOLS.filter((t) => t.id !== "agents" && (t.repo.some(inRepo) || t.home.some(inHome))).map((t) => t.id);
  return found.length === 0 && inRepo("AGENTS.md") ? ["agents"] : found;
}
