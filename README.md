# rafty-adapters

Traduz um harness do Rafty para os arquivos que cada IA lê. Só funções puras, sem
dependência de runtime: o CLI usa para gravar no disco e o site usa para mostrar o
que cada IA recebe.

```ts
import { adapt, gaps } from "rafty-adapters";

adapt(brain, ["claude", "cursor"]); // [{ path, content, risk, strategy, tools, cards }]
gaps(brain, ["cursor"]);            // o que o Cursor não consegue cumprir
```

## O que cada IA recebe

Conferido na documentação de cada uma em 2026-12-16.

| IA | Instruções | Skills e comandos | Subagentes | MCP | Bloqueios |
|---|---|---|---|---|---|
| `claude` | `CLAUDE.md` | `.claude/skills`, `.claude/commands` | `.claude/agents/*.md` | `.mcp.json` | `.claude/settings.json` |
| `codex` | `AGENTS.md` | `.agents/skills` | `.codex/agents/*.toml` | `.codex/config.toml` | `.codex/rules/rafty.rules` (só comandos) |
| `cursor` | `AGENTS.md` | `.agents/skills` | `.cursor/agents/*.md` | `.cursor/mcp.json` | só texto |
| `copilot` | `AGENTS.md` | `.github/skills` | `.github/agents/*.agent.md` | `.mcp.json` | só texto |
| `antigravity` | `AGENTS.md` | `.agents/skills` | `.agents/agents/*.md` | `.agents/mcp_config.json` | só texto |
| `devin` (Windsurf) | `AGENTS.md` | `.agents/skills` | `.devin/agents/*.md` | `.devin/mcp_config.json` | `.devin/config.json` |
| `agents` (as outras) | `AGENTS.md`, com o índice das skills | `.agents/skills` | não | não | só texto |

- Arquivo que serve a várias IAs sai uma vez, com todas em `tools`.
- Comando vira skill com `disable-model-invocation` fora do Claude Code, porque as
  outras ferramentas aposentaram comandos.
- Modelo, hooks e `env` da peça de runtime são do Claude Code e não atravessam.
- Todo bloqueio também é escrito no `AGENTS.md`. Onde a ferramenta não barra de
  verdade, `gaps()` devolve `limits`.
- `allow` não atravessa: libera comando sem perguntar, e cada ferramenta já decide
  isso com a pessoa.
- Formato sem documentação não é adivinhado: fica de fora e vira `gap`.

## Plugin do Claude Code

`claudePlugin(brain)` devolve os arquivos de um plugin (skills, comandos, subagentes,
hooks e MCP), ou `[]` se o harness não tem nada disso. Instruções, regras, permissões
e modelo não cabem num plugin. `pluginRuns(files)` lista o que ele roda ou contata
sozinho, e `pluginVariables(files)`, as variáveis que os servidores MCP esperam.
`settingsRuns(brain)` lista o que só o `connect` traz: as chaves do `settings.json` que
rodam comando (`EXEC_SETTINGS`) e as que não conhecemos.

## Risco e escrita

`risk: "privileged"` marca o que sobe processo (MCP com `command`), roda shell ou
libera permissão. Quem grava tem que pedir confirmação.

| `strategy` | Como gravar |
|---|---|
| `managed-block` | Entre marcadores, sem tocar no resto do arquivo |
| `managed-toml` | Idem, com marcador `#`. Antes, `dropTables()` tira o que o usuário já declarou |
| `merge-json` | Fundido ao JSON que existe |
| `whole-file` | O arquivo é do Rafty |
| `exact-file` | Arquivo da pessoa (peça `file`): mesmo caminho e mesmo texto, sem tradução |

## Testes

```bash
npm install
npm test
```

O site guarda uma cópia da saída em `rafty-web/src/lib/adapters`. Depois de mudar
algo aqui, rode `npm run sync:adapters` no `rafty-web`.
