export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9\s-]/g, "")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .slice(0, 60)
      .replace(/^-|-$/g, "") || "item"
  );
}

export type Json = Record<string, unknown>;

export function isObject(v: unknown): v is Json {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Interpreta o content como objeto JSON; null se não for. */
export function tryObject(content: string): Json | null {
  try {
    const v: unknown = JSON.parse(content);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/** Escapa um valor escalar pra frontmatter YAML. */
export function yamlScalar(value: string): string {
  const v = value.replace(/\s*\n\s*/g, " ").trim();
  return v === "" || /[:#"'{}[\],&*?|<>=!%@`]/.test(v) || /^(-|true|false|null|~|[\d.]+$)/i.test(v) ? JSON.stringify(v) : v;
}

export function frontmatter(fields: Record<string, string | boolean | undefined>): string {
  const lines = Object.entries(fields)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? yamlScalar(v) : v}`);
  return `---\n${lines.join("\n")}\n---\n`;
}

const FRONTMATTER = /^\s*---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * Separa o frontmatter do corpo. Lê só o que uma peça usa: escalares, listas e
 * texto em várias linhas. Estrutura aninhada é ignorada, não traduzida.
 */
export function splitFrontmatter(content: string): { raw: string; meta: Record<string, string>; body: string } | null {
  const m = FRONTMATTER.exec(content);
  if (!m) return null;
  const meta: Record<string, string> = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let value = kv[2].trim();
    if (value === "" || /^[>|][+-]?$/.test(value)) {
      const nested: string[] = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || /^- /.test(lines[i + 1]))) nested.push(lines[++i].trim());
      const list = value === "" && nested.every((l) => l.startsWith("- "));
      value = list ? nested.map((l) => unquote(l.slice(2))).join(", ") : nested.join(" ");
    } else if (/^\[.*\]$/.test(value)) {
      value = value.slice(1, -1).split(",").map((v) => unquote(v)).filter(Boolean).join(", ");
    }
    meta[kv[1]] = unquote(value);
  }
  return { raw: m[1], meta, body: content.slice(m[0].length).replace(/^(\r?\n)+/, "") };
}

function unquote(raw: string): string {
  const v = raw.trim();
  if (/^".*"$/s.test(v)) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1);
    }
  }
  return /^'.*'$/s.test(v) ? v.slice(1, -1).replace(/''/g, "'") : v;
}

/** JSON.stringify escapa tudo que uma string básica do TOML exige, menos o DEL. */
export function tomlString(v: string): string {
  return JSON.stringify(v).replace(/\x7f/g, "\\u007f");
}

export function tomlKey(k: string): string {
  return /^[\w-]+$/.test(k) ? k : tomlString(k);
}
