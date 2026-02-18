import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const fsp = fs.promises;

/**
 * Auto-discover command modules in ./commands.
 * Each module must export:
 *   - commands: string[]
 *   - execute(ctx): Promise<void>
 */
export async function loadCommandModules(commandsDirUrl) {
  const dirPath = fileURLToPath(commandsDirUrl);
  const entries = await fsp.readdir(dirPath, { withFileTypes: true });

  const modules = [];

  for (const ent of entries) {
    if (!ent.isFile()) continue;

    const ext = path.extname(ent.name);
    if (ext !== '.mjs' && ext !== '.js') continue;

    // Skip files that look like helpers
    if (ent.name.startsWith('_')) continue;

    const full = path.join(dirPath, ent.name);
    const mod = await import(pathToFileURL(full));

    if (!Array.isArray(mod.commands) || typeof mod.execute !== 'function') {
      console.warn(`[commands] Skipping ${ent.name}: missing exports { commands[], execute() }`);
      continue;
    }

    modules.push({
      file: ent.name,
      commands: mod.commands,
      execute: mod.execute,
    });
  }

  return modules;
}

export function buildCommandRegistry(modules) {
  const registry = new Map();

  for (const m of modules) {
    for (const cmd of m.commands) {
      if (registry.has(cmd)) {
        const prev = registry.get(cmd);
        throw new Error(
          `Duplicate command mapping for ${cmd}: ${prev.file} and ${m.file}. ` +
            `Each command must be unique.`,
        );
      }
      registry.set(cmd, m);
    }
  }

  return registry;
}
