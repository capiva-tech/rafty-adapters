// Só funções puras: a mesma lib roda no CLI e no navegador.
export * from "./types.js";
export { adapt, dropTables, gaps, pieceRisk, portableSkill, type Gap } from "./adapt.js";
export { isFilePath, marksOf, type Marks } from "./files.js";
export { claudePlugin, pluginRuns, pluginVariables, type PluginFile, type PluginRun } from "./plugin.js";
export { EXEC_SETTINGS, settingsRuns } from "./settings.js";
export { detectTools, TOOL_IDS, TOOLS, toolOf, type Tool } from "./tools.js";
export { slugify } from "./utils.js";
