import { describe, expect, it } from 'vitest';
import {
	appendToNote,
	buildNewNote,
	hasParentSegment,
	renderClipping,
	sanitizeFilename,
} from '../src/bookNoteWriter';
import { hashClipping } from '../src/parser';
import { Book, Clipping, ClippingType } from '../src/types';

function makeClipping(overrides: Partial<Clipping> = {}): Clipping {
	const base = {
		bookKey: 'Fahrenheit 451 (Ray Bradbury)',
		title: 'Fahrenheit 451',
		authors: ['Ray Bradbury'],
		type: 'highlight' as ClippingType,
		page: '92' as string | null,
		location: '1406-1407' as string | null,
		addedAt: '2016-03-26T14:59:39' as string | null,
		text: 'It was a pleasure to burn.',
		truncated: false,
		...overrides,
	};
	return {
		...base,
		hash: hashClipping(base.bookKey, base.location, base.type, base.text),
	};
}

const BOOK: Book = {
	key: 'Fahrenheit 451 (Ray Bradbury)',
	title: 'Fahrenheit 451',
	authors: ['Ray Bradbury'],
	clippings: [],
};

describe('sanitizeFilename', () => {
	it('strips characters illegal on macOS/Windows and special in Obsidian', () => {
		expect(sanitizeFilename('What If? (Randall Munroe)')).toBe(
			'What If (Randall Munroe)',
		);
		expect(sanitizeFilename('C:\\path/to|file*"<>#^[]')).toBe('C path to file');
	});

	it('trims trailing dots and spaces (Windows)', () => {
		expect(sanitizeFilename('Title... ')).toBe('Title');
	});

	it('suffixes Windows reserved device names', () => {
		expect(sanitizeFilename('CON')).toBe('CON_');
		expect(sanitizeFilename('aux')).toBe('aux_');
		expect(sanitizeFilename('Com3')).toBe('Com3_');
		// Not a reserved name on its own — must not be mangled.
		expect(sanitizeFilename('Console Wars')).toBe('Console Wars');
	});

	it('suffixes reserved device names with a dotted remainder, preserving it', () => {
		expect(sanitizeFilename('CON.txt')).toBe('CON_.txt');
		expect(sanitizeFilename('lpt1.backup')).toBe('lpt1_.backup');
	});

	it('does not treat COM0/LPT0 as reserved (only COM1-9/LPT1-9 are)', () => {
		expect(sanitizeFilename('COM0')).toBe('COM0');
		expect(sanitizeFilename('LPT0')).toBe('LPT0');
	});
});

describe('sanitizeFilename length and control characters', () => {
	const bytes = (value: string) => new TextEncoder().encode(value).length;

	it('replaces control characters, which filesystems reject', () => {
		expect(sanitizeFilename('Bad\u0000Book\u0007')).toBe('Bad Book');
	});

	it('caps names at 200 UTF-8 bytes without splitting a character', () => {
		for (const long of ['x'.repeat(300), '本'.repeat(120), '😀'.repeat(80)]) {
			const name = sanitizeFilename(long);
			expect(bytes(name)).toBeLessThanOrEqual(200);
			expect(name).not.toMatch(/\p{Surrogate}/u);
		}
		expect(sanitizeFilename('x'.repeat(200))).toBe('x'.repeat(200));
	});

	it('keeps long names that share a beginning distinct', () => {
		const prefix = 'x'.repeat(250);
		expect(sanitizeFilename(`${prefix} one`)).not.toBe(
			sanitizeFilename(`${prefix} two`),
		);
	});

	it('measures after NFC, which Obsidian applies to paths', () => {
		// U+0958 is 3 bytes as written and 6 bytes once normalized.
		const name = sanitizeFilename('\u0958'.repeat(60));
		expect(bytes(name.normalize('NFC'))).toBeLessThanOrEqual(200);
	});
});

describe('hasParentSegment', () => {
	it('flags a .. segment with either slash', () => {
		for (const folder of ['..', '../x', 'a/../b', 'a\\..\\b', 'Books/ .. ']) {
			expect(hasParentSegment(folder)).toBe(true);
		}
	});

	it('allows folders that cannot climb out', () => {
		for (const folder of ['Reference/Books', './Books', '.books', 'a...b', '...']) {
			expect(hasParentSegment(folder)).toBe(false);
		}
	});
});

describe('renderClipping', () => {
	it('renders text with page and location', () => {
		expect(renderClipping(makeClipping())).toBe(
			'- It was a pleasure to burn. (Page 92, Location 1406-1407)',
		);
	});

	it('renders location-only when page is absent', () => {
		expect(renderClipping(makeClipping({ page: null }))).toBe(
			'- It was a pleasure to burn. (Location 1406-1407)',
		);
	});

	it('indents multi-line text to stay within one bullet', () => {
		const rendered = renderClipping(
			makeClipping({ text: 'First line.\n\nSecond line.' }),
		);
		expect(rendered).toBe(
			'- First line.\n  \n  Second line. (Page 92, Location 1406-1407)',
		);
	});

	it('renders a visible stub for truncated clippings', () => {
		const rendered = renderClipping(makeClipping({ text: '', truncated: true }));
		expect(rendered).toContain('Clipping limit reached');
		expect(rendered).toContain('(Page 92, Location 1406-1407)');
	});

	it('renders bookmarks as a labeled bullet', () => {
		const rendered = renderClipping(
			makeClipping({ type: 'bookmark', text: '', page: null, location: '346' }),
		);
		expect(rendered).toBe('- Bookmark (Location 346)');
	});
});

describe('renderClipping — markup that can load or run', () => {
	const body = (text: string) =>
		renderClipping(makeClipping({ text, page: null, location: null })).slice(2);

	it('writes < as an entity, so no HTML or Templater tag survives', () => {
		expect(body('<iframe src=x> <% tp.run() %>')).toBe(
			'&lt;iframe src=x> &lt;% tp.run() %>',
		);
		// A backslash would be swallowed by a preceding bare URL.
		expect(body('http://a.example/<img src=y>')).toBe(
			'http://a.example/&lt;img src=y>',
		);
	});

	it('neutralises images and embeds but leaves links alone', () => {
		expect(body('![a](http://e/p.png) ![[Private]]')).toBe(
			'\\![a](http://e/p.png) \\![[Private]]',
		);
		expect(body('[[Note]] [site](http://e) wow!')).toBe(
			'[[Note]] [site](http://e) wow!',
		);
	});

	it('neutralises code fences, inline code and comments', () => {
		expect(body('```dataviewjs')).toBe('\\`\\`\\`dataviewjs');
		expect(body('`$= 1`')).toBe('\\`$= 1\\`');
		expect(body('~~~js')).toBe('\\~\\~\\~js');
		expect(body('%% hidden')).toBe('\\%\\% hidden');
	});

	it('cannot be undone by a backslash already in the text', () => {
		expect(body('\\`x')).toBe('\\\\\\`x');
		expect(body('\\![a](b)')).toBe('\\\\\\![a](b)');
	});

	it('leaves ordinary formatting as it was', () => {
		const text = '**bold** _it_ #tag ~~gone~~ 50% > quoted';
		expect(body(text)).toBe(text);
	});

	it('treats a lone carriage return as a line break', () => {
		expect(body('one\rtwo\r\nthree')).toBe('one\n  two\n  three');
	});

	it('escapes the page and location label', () => {
		expect(
			renderClipping(makeClipping({ page: '<b>', location: '`1`' })),
		).toContain('(Page &lt;b>, Location \\`1\\`)');
	});

	it('keeps < out of the raw frontmatter without changing its value', () => {
		const title = 'A <% tp.run() %> Book';
		const note = buildNewNote({ ...BOOK, title }, [makeClipping()]);
		expect(note).not.toContain('<%');
		const line = note.split('\n').find((l) => l.startsWith('title: '))!;
		expect(JSON.parse(line.slice('title: '.length))).toBe(title);
	});
});

describe('buildNewNote', () => {
	it('produces frontmatter plus per-type sections', () => {
		const note = buildNewNote(BOOK, [
			makeClipping(),
			makeClipping({
				type: 'note',
				text: 'remember this for the essay',
				page: '45',
				location: '812',
			}),
		]);
		expect(note).toBe(
			[
				'---',
				'title: "Fahrenheit 451"',
				'author:',
				'  - "Ray Bradbury"',
				'source: kindle',
				'tags: [books]',
				'---',
				'',
				'## Highlights',
				'',
				'- It was a pleasure to burn. (Page 92, Location 1406-1407)',
				'',
				'## Notes',
				'',
				'- remember this for the essay (Page 45, Location 812)',
				'',
			].join('\n'),
		);
	});

	it('writes no tracking markers into the note', () => {
		// Sync state lives in the plugin's data.json, never in the note. Nothing
		// generated may carry an ID comment or a delimited region the plugin
		// would later have to own, parse back, or rewrite — that is what keeps
		// output append-only and the user's file entirely theirs.
		const note = buildNewNote(BOOK, [
			makeClipping(),
			makeClipping({ type: 'note', text: 'remember this', location: '812' }),
		]);
		const appended = appendToNote(
			note,
			[makeClipping({ text: 'Later highlight.', location: '900-901' })],
		);

		for (const output of [note, appended]) {
			expect(output).not.toContain('<!--');
			expect(output).not.toContain('-->');
			expect(output).not.toMatch(/kindle[- ]clippings[- ]sync/i);
			expect(output).not.toMatch(/\b(start|end|begin)\s*marker\b/i);
		}
		// The clipping hash is the sync key — it must never be echoed into output.
		expect(appended).not.toContain(makeClipping().hash);
	});

	it('escapes quotes in YAML values', () => {
		const note = buildNewNote(
			{ ...BOOK, title: 'The "Best" Book' },
			[makeClipping()],
		);
		expect(note).toContain('title: "The \\"Best\\" Book"');
	});

	it('escapes backslashes in YAML values', () => {
		const note = buildNewNote(
			{ ...BOOK, title: 'C:\\Users\\Book' },
			[makeClipping()],
		);
		expect(note).toContain('title: "C:\\\\Users\\\\Book"');
	});

	it('omits empty sections', () => {
		const note = buildNewNote(BOOK, [makeClipping()]);
		expect(note).not.toContain('## Notes');
		expect(note).not.toContain('## Bookmarks');
	});

	it('renders an absolute cover image URL after frontmatter when coverUrl is set', () => {
		const note = buildNewNote(
			{
				...BOOK,
				coverUrl:
					'https://m.media-amazon.com/images/P/B0DQLMS9VG.01._SL500_.jpg',
			},
			[makeClipping()],
		);
		expect(note).toContain(
			'![book-cover](https://m.media-amazon.com/images/P/B0DQLMS9VG.01._SL500_.jpg)',
		);
		const frontmatterEnd = note.indexOf('---', 4);
		const coverIdx = note.indexOf('![book-cover]');
		const highlightsIdx = note.indexOf('## Highlights');
		expect(frontmatterEnd).toBeGreaterThan(0);
		expect(coverIdx).toBeGreaterThan(frontmatterEnd);
		expect(highlightsIdx).toBeGreaterThan(coverIdx);
	});

	it('omits a cover image when coverUrl is not set', () => {
		const note = buildNewNote(BOOK, [makeClipping()]);
		expect(note).not.toMatch(/!\[book-cover\]/);
		expect(note).not.toContain('media-amazon.com');
	});
});

describe('appendToNote — idempotent append-only semantics', () => {
	const existing = [
		'---',
		'title: "Fahrenheit 451"',
		'source: kindle',
		'---',
		'',
		'## Highlights',
		'',
		'- It was a pleasure to burn. (Page 92, Location 1406-1407)',
		'',
		'My own commentary paragraph that must survive syncs.',
		'',
		'## Notes',
		'',
		'- remember this for the essay (Page 45, Location 812)',
		'',
	].join('\n');

	it('appends a new highlight at the end of the Highlights section', () => {
		const added = makeClipping({
			text: 'New highlight.',
			page: '100',
			location: '1500',
		});
		const result = appendToNote(existing, [added]);
		const lines = result.split('\n');
		const idx = lines.indexOf('- New highlight. (Page 100, Location 1500)');
		expect(idx).toBeGreaterThan(
			lines.indexOf('My own commentary paragraph that must survive syncs.'),
		);
		expect(idx).toBeLessThan(lines.indexOf('## Notes'));
	});

	it('leaves all existing content untouched', () => {
		const added = makeClipping({ text: 'New highlight.', location: '1500' });
		const result = appendToNote(existing, [added]);
		for (const line of existing.split('\n')) {
			expect(result).toContain(line);
		}
		expect(result).toContain('My own commentary paragraph that must survive syncs.');
	});

	it('appends a missing section at the end of the note', () => {
		const noNotesSection = existing.replace(
			/## Notes[\s\S]*$/,
			'',
		);
		const added = makeClipping({
			type: 'note',
			text: 'a new note',
			page: null,
			location: '900',
		});
		const result = appendToNote(noNotesSection, [added]);
		expect(result).toMatch(/## Notes\n\n- a new note \(Location 900\)\n$/);
	});

	it('handles appending into an empty section', () => {
		const emptySection = '# Book\n\n## Highlights\n';
		const added = makeClipping({ text: 'First!', page: null, location: '1' });
		const result = appendToNote(emptySection, [added]);
		expect(result).toContain('## Highlights\n\n- First! (Location 1)');
	});

	it('is a no-op transformation when there is nothing to add', () => {
		expect(appendToNote(existing, [])).toBe(existing);
	});

	it('never adds a cover image when appending to an existing note', () => {
		const added = makeClipping({ text: 'New highlight.', location: '1500' });
		const result = appendToNote(existing, [added]);
		expect(result).not.toMatch(/!\[book-cover\]/);
		expect(result).not.toContain('media-amazon.com');
	});
});

describe('highlight styles', () => {
	const single = makeClipping();
	const multi = makeClipping({ text: 'First paragraph.\n\nSecond paragraph.' });
	const bare = makeClipping({ page: null, location: null });
	const label = 'Page 92, Location 1406-1407';
	const other = makeClipping({ location: '1500', text: 'Another line.' });

	it('renders a quote', () => {
		expect(renderClipping(single, 'quote')).toBe(
			`> It was a pleasure to burn.\n>\n> — ${label}`,
		);
		expect(renderClipping(multi, 'quote')).toBe(
			`> First paragraph.\n>\n> Second paragraph.\n>\n> — ${label}`,
		);
		expect(renderClipping(bare, 'quote')).toBe('> It was a pleasure to burn.');
	});

	it('renders a callout', () => {
		expect(renderClipping(single, 'callout')).toBe(
			`> [!quote] ${label}\n> It was a pleasure to burn.`,
		);
		expect(renderClipping(multi, 'callout')).toBe(
			`> [!quote] ${label}\n> First paragraph.\n>\n> Second paragraph.`,
		);
		expect(renderClipping(bare, 'callout')).toBe(
			'> [!quote]\n> It was a pleasure to burn.',
		);
	});

	it.each(['quote', 'callout'] as const)(
		'keeps notes, bookmarks and stubs as bullets in %s style',
		(style) => {
			for (const clipping of [
				makeClipping({ type: 'note' }),
				makeClipping({ type: 'bookmark', text: '' }),
				makeClipping({ truncated: true, text: '' }),
			]) {
				expect(renderClipping(clipping, style)).toBe(renderClipping(clipping));
			}
		},
	);

	it('escapes quoted text that would become a callout', () => {
		const tricky = makeClipping({ text: '[!warning] careful' });
		expect(renderClipping(tricky, 'quote')).toMatch(/^> \\\[!warning\] careful\n/);
	});

	it.each(['bullet', 'quote', 'callout'] as const)(
		'neutralizes markup in %s style',
		(style) => {
			const out = renderClipping(
				makeClipping({ text: '<b> ![[x]] `code`' }),
				style,
			);
			expect(out).toContain('&lt;b> \\![[x]] \\`code\\`');
		},
	);

	it.each(['quote', 'callout'] as const)(
		'separates adjacent %s blocks with a blank line',
		(style) => {
			const blocks = `${renderClipping(single, style)}\n\n${renderClipping(other, style)}`;
			expect(buildNewNote(BOOK, [single, other], style)).toContain(
				`## Highlights\n\n${blocks}\n`,
			);
			const note = buildNewNote(BOOK, [single], style);
			expect(appendToNote(note, [other], style)).toBe(
				`${note}\n${renderClipping(other, style)}\n`,
			);
		},
	);

	it('separates a callout appended under bullets', () => {
		const note = buildNewNote(BOOK, [single]);
		expect(appendToNote(note, [other], 'callout')).toBe(
			`${note}\n${renderClipping(other, 'callout')}\n`,
		);
	});

	it('separates a bullet appended under callouts', () => {
		const note = buildNewNote(BOOK, [single], 'callout');
		expect(appendToNote(note, [other])).toBe(
			`${note}\n${renderClipping(other)}\n`,
		);
	});

	it('separates a stub bullet from the quotes around it', () => {
		const stub = makeClipping({ truncated: true, text: '', location: '1450' });
		expect(buildNewNote(BOOK, [single, stub, other], 'quote')).toContain(
			[single, stub, other].map((c) => renderClipping(c, 'quote')).join('\n\n'),
		);
	});

	it('stays in the Highlights section, with a blank line before the next heading', () => {
		const note = `${buildNewNote(BOOK, [single])}## My thoughts\n\nMine.\n`;
		const out = appendToNote(note, [other], 'callout');
		expect(out).toContain(
			`${renderClipping(single)}\n\n${renderClipping(other, 'callout')}\n\n## My thoughts\n\nMine.\n`,
		);
	});

	it('adds a blank line below a block when user text follows directly', () => {
		const note = '## Highlights\n## Mine';
		expect(appendToNote(note, [other], 'quote')).toBe(
			`## Highlights\n\n${renderClipping(other, 'quote')}\n\n## Mine`,
		);
	});
});

describe('highlight style edge cases', () => {
	it.each(['quote', 'callout'] as const)(
		'keeps a highlight without text as a bullet in %s style',
		(style) => {
			const empty = makeClipping({ text: '' });
			expect(renderClipping(empty, style)).toBe(renderClipping(empty));
		},
	);

	it('escapes a nested callout in quoted text', () => {
		const tricky = makeClipping({ text: '> [!warning] careful' });
		expect(renderClipping(tricky, 'quote')).toMatch(
			/^> > \\\[!warning\] careful\n/,
		);
	});
});

describe('appendToNote — code fences', () => {
	const added = makeClipping({ text: 'Another line.' });
	const bullet = renderClipping(added);

	it('does not end a section at a "#" line inside a fence', () => {
		const note = '## Highlights\n\n```sh\n# comment\n```\n';
		expect(appendToNote(note, [added])).toBe(
			`## Highlights\n\n\`\`\`sh\n# comment\n\`\`\`\n${bullet}\n`,
		);
	});

	it('ignores a section heading inside a fence', () => {
		const note = '~~~\n## Highlights\n~~~\n';
		expect(appendToNote(note, [added])).toBe(
			`${note}\n## Highlights\n\n${bullet}\n`,
		);
	});

	it('still finds headings after a fence that is never closed', () => {
		const note = '```\n\n## Highlights\n';
		expect(appendToNote(note, [added])).toBe(
			`\`\`\`\n\n## Highlights\n\n${bullet}\n`,
		);
	});
});
