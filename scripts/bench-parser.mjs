// Times parseClippings() on generated clippings files.
//
//   npm run bench                        # src/parser.ts, all cases
//   npm run bench -- path/to/parser.ts   # another copy, e.g. from an old commit
//   npm run bench -- src/parser.ts heavy # only cases whose name contains "heavy"
//
// The data is seeded, so two runs parse the same bytes.
import { build } from 'esbuild';
import { resolve } from 'node:path';

const entry = resolve(process.argv[2] ?? 'src/parser.ts');
const only = process.argv[3] ?? '';
const MAX_RUNS = 5;
const MAX_MS = 1500; // per case, so slow cases are not repeated

const { outputFiles } = await build({
	entryPoints: [entry],
	bundle: true,
	format: 'esm',
	write: false,
});
const { parseClippings } = await import(
	`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
);

function random(seed) {
	let state = seed;
	return (below) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return Math.floor((state / 2 ** 32) * below);
	};
}

function words(rand, length) {
	let text = '';
	while (text.length < length) {
		text += `${rand(36 ** 4).toString(36)}${rand(12) === 0 ? '\n' : ' '}`;
	}
	return text.slice(0, length).trim();
}

/**
 * `spacing` is the location gap between highlights in a book; at 1 with a
 * `span` of 40, each overlaps about 80 others. Each highlight is written
 * `drafts` times with growing text, and only the last should be kept.
 */
function generate({ count, books, chars, spacing, span, stubs = 0, drafts = 1 }) {
	const rand = random(count + chars);
	const entries = [];
	for (let i = 0; i < count; i++) {
		const start = 1 + Math.floor(i / books) * spacing;
		const seconds = String(i % 60).padStart(2, '0');
		const minutes = String(Math.floor(i / 60) % 60).padStart(2, '0');
		const hours = String(Math.floor(i / 3600) % 24).padStart(2, '0');
		const text =
			rand(100) < stubs
				? '<You have reached the clipping limit for this item>'
				: words(rand, chars);
		for (let draft = 1; draft <= drafts; draft++) {
			const body = text.slice(0, Math.ceil((text.length * draft) / drafts));
			entries.push(
				`Book ${i % books} (Some Author)\r\n` +
					`- Your Highlight on page ${start} | location ${start}-${start + span} | ` +
					`Added on Saturday, ${1 + (Math.floor(i / 86400) % 28)} March 2016 ${hours}:${minutes}:${seconds}\r\n` +
					`\r\n${body}\r\n==========\r\n`,
			);
		}
	}
	return entries.join('');
}

const typical = { books: 20, chars: 200, spacing: 10, span: 3 };
const cases = {
	'typical, 500': { ...typical, count: 500 },
	'typical, 5,000': { ...typical, count: 5000 },
	'typical, 20,000': { ...typical, count: 20000 },
	'one book, 5,000': { ...typical, count: 5000, books: 1 },
	'half stubs, 5,000': { ...typical, count: 5000, stubs: 50 },
	'three drafts, 5,000': { ...typical, count: 5000, drafts: 3 },
	'heavy overlap, 5,000': { ...typical, count: 5000, spacing: 1, span: 40 },
	'long paragraphs, 1,000': {
		count: 1000,
		books: 5,
		chars: 3000,
		spacing: 1,
		span: 3,
	},
};

const selected = Object.entries(cases).filter(([name]) => name.includes(only));
if (selected.length === 0) {
	console.error(
		`No case matches "${only}". Cases:\n  ${Object.keys(cases).join('\n  ')}`,
	);
	process.exit(1);
}

function medianOf(times) {
	const sorted = [...times].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

for (const [name, options] of selected) {
	const raw = generate(options);
	const times = [];
	let kept = 0;
	let spent = 0;
	while (times.length < MAX_RUNS && spent < MAX_MS) {
		const start = performance.now();
		kept = parseClippings(raw).length;
		const elapsed = performance.now() - start;
		times.push(elapsed);
		spent += elapsed;
	}
	console.log(
		`${name.padEnd(24)} ${medianOf(times).toFixed(1).padStart(9)} ms   ${kept} kept`,
	);
}
