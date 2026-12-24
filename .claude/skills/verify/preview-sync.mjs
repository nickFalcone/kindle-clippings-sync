// Runs the real sync (src/main.ts) on a clippings file and writes the notes to
// a folder, using the in-memory Obsidian mock from tests/. Never opens a vault.
//
//   node .claude/skills/verify/preview-sync.mjs <clippings.txt> <new-out-dir>
//
// Syncs twice: the second pass must change nothing (append-only invariant).
import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [clippings, out] = process.argv.slice(2);
if (!clippings || !out) {
	console.error('usage: preview-sync.mjs <clippings.txt> <new-out-dir>');
	process.exit(2);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const { outputFiles } = await build({
	stdin: {
		contents: `export { default as Plugin } from './src/main';
			export { App, notices } from './tests/mocks/obsidian';`,
		resolveDir: root,
		loader: 'ts',
	},
	alias: { obsidian: join(root, 'tests/mocks/obsidian.ts') },
	bundle: true,
	format: 'cjs',
	platform: 'node',
	write: false,
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(
	mod,
	mod.exports,
	createRequire(import.meta.url),
);
const { App, Plugin, notices } = mod.exports;

const app = new App();
const plugin = new Plugin(app, { id: 'kindle-clippings-sync', version: '0.0.0' });
await plugin.loadPersisted();
plugin.settings.clippingsPath = resolve(clippings);

await plugin.syncClippings();
console.log('first sync: ', notices.at(-1));
const first = new Map(app.vault.files);
await plugin.syncClippings();
console.log('second sync:', notices.at(-1));

// Fails if the folder exists, so a mistyped path cannot overwrite real notes.
await mkdir(out);
for (const [path, text] of first) await writeFile(join(out, basename(path)), text);
console.log(`${first.size} notes written to ${out}`);

const changed = [...app.vault.files].filter(([path, text]) => first.get(path) !== text);
if (first.size === 0 || changed.length > 0) {
	console.error(
		first.size === 0
			? 'FAIL: no notes produced'
			: `FAIL: second sync changed ${changed.length} notes: ${changed.map(([p]) => p).join(', ')}`,
	);
	process.exit(1);
}
