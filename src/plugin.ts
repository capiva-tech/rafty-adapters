import { adapt } from "./adapt.js";
import { BrainExport, OutputFile } from "./types.js";
import { isObject, Json, slugify, tryObject } from "./utils.js";

/**
 * O harness como plugin do Claude Code: skills, comandos, subagentes, hooks e
 * MCP. Um plugin não leva instruções, regras, permissões nem modelo. Vazio
 * quando não sobra nada que ele leve.
 */
export function claudePlugin(brain: BrainExport): Pick<OutputFile, "path" | "content" | "risk" | "cards">[] {
  const files = adapt(brain, ["claude"]).flatMap(({ path, content, risk, cards }) => {
    if (path === ".mcp.json") return [{ path, content, risk, cards }];
    if (path === ".claude/settings.json") {
      const hooks = validHooks(tryObject(content)?.hooks);
      return Object.keys(hooks).length ? [{ path: "hooks/hooks.json", content: JSON.stringify({ hooks }, null, 2) + "\n", risk, cards }] : [];
    }
    return path.startsWith(".claude/") ? [{ path: path.slice(".claude/".length), content, risk, cards }] : [];
  });
  if (!files.length) return [];
  // Sem `version`: o Claude Code usa o hash do pacote, que só muda com o conteúdo.
  const manifest = JSON.stringify({ name: slugify(brain.brain.name) }, null, 2) + "\n";
  return [{ path: ".claude-plugin/plugin.json", content: manifest, risk: "safe", cards: [] }, ...files];
}

/** Só o formato conhecido passa: o que vai no plugin é exatamente o que a página consegue mostrar. */
function validHooks(hooks: unknown): Record<string, Json[]> {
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
