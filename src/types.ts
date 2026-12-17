/** Formato de entrada = o que o endpoint /pull?format=json do rafty-api devolve. */
export interface BrainCard {
  type:
    | "instruction"
    | "spec"
    | "harness"
    | "boundary"
    | "rule"
    | "memory"
    | "knowledge"
    | "prompt"
    | "skill"
    | "agent"
    | "mcp"
    | "integration"
    /** Um arquivo do repositório, sem tradução: o título é o caminho, o conteúdo é o texto exato. */
    | "file"
    | string;
  title: string;
  content: string;
  /** Como interpretar `content`. Ausente = heurística por tipo. */
  contentFormat?: "markdown" | "json" | "frontmatter" | null;
  tags?: string[];
  folder?: string | null;
}

export interface BrainExport {
  rafty?: { version: number; revision?: number | null };
  brain: {
    id?: string;
    name: string;
    slug?: string;
    description?: string | null;
  };
  cards: BrainCard[];
  /** Assinatura HMAC opcional do payload (calculada sem este campo). */
  signature?: string;
}

/** As IAs que o Rafty atende. `agents` é qualquer outra que leia AGENTS.md. */
export type ToolId = "claude" | "codex" | "cursor" | "copilot" | "antigravity" | "devin" | "agents";

/**
 * Nível de risco de aplicar o arquivo em disco.
 * - "safe": só instrui a IA ou restringe o que ela pode fazer. Aplicável direto.
 * - "privileged": pode EXECUTAR algo na máquina (hooks de shell, env com segredos,
 *   servidores MCP com `command`) ou liberar permissões. Exige confirmação humana.
 */
export type Risk = "safe" | "privileged";

/**
 * Estratégia de escrita:
 * - "managed-block": mescla dentro de marcadores, preservando o resto do arquivo
 *   (arquivos compartilhados com o usuário: CLAUDE.md, AGENTS.md…).
 * - "managed-toml": o mesmo, com marcador de comentário TOML. Quem escreve precisa
 *   tirar com `dropTables` o que o usuário já declarou: tabela repetida invalida
 *   o arquivo inteiro.
 * - "whole-file": o Rafty é dono do arquivo inteiro (arquivos gerados).
 * - "exact-file": arquivo da pessoa (peça `file`), gravado byte a byte. O que já
 *   existe diferente no disco só sai com um sim.
 * - "merge-json": deep-merge das chaves de topo (settings.json).
 */
export type WriteStrategy = "managed-block" | "managed-toml" | "whole-file" | "exact-file" | "merge-json";

export interface OutputFile {
  /** Caminho relativo à raiz do repositório. */
  path: string;
  content: string;
  risk: Risk;
  strategy: WriteStrategy;
  /** As IAs escolhidas que leem este arquivo. Um arquivo pode servir a várias. */
  tools: ToolId[];
  /** Índices em `cards` das peças que o formam. */
  cards: number[];
}
