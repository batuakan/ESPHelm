// Writes manifest.json next to the preview modules (ADR-0048): for each module, what its display
// says in hello (kind, fontLineHeights, digitFontLineHeights), read from the module itself, so the
// editor can pick the module a display draws like.
//
// node manifest.mjs <modules dir>
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = process.argv[2];
const modules = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith('.js')).sort()) {
  const { default: load } = await import(pathToFileURL(join(dir, file)).href);
  const m = await load({ print: () => {} });
  m._ep_init(64, 64);
  const info = JSON.parse(m.UTF8ToString(m._ep_info()));
  modules.push({ name: file.replace(/\.js$/, ''), ...info });
}
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ modules }, null, 2) + '\n');
console.log(`manifest.json: ${modules.map((m) => m.name).join(', ')}`);
