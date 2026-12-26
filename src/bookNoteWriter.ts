import { hashClipping } from './parser';
import { Book, Clipping, ClippingType, HighlightStyle } from './types';

/**
 * Produces note content from parsed clippings. Pure string-in/string-out —
 * no Obsidian API — so the append-only/idempotent logic is unit-testable.
 *
 * The plugin only ever APPENDS to existing notes: it never rewrites or
 * deletes lines it wrote earlier, so manual edits anywhere in the note are
 * safe. What has already been synced is tracked in SyncStateStore, not by
 * re-reading the note (see syncState.ts).
 */

/**
 * Template knobs live here in one place — tweak headings, ordering, or the
 * renderers below to change the output format.
 */
export const TEMPLATE = {
	headings: {
		highlight: '## Highlights',
		note: '## Notes',
		bookmark: '## Bookmarks',
	} satisfies Record<ClippingType, string>,
	/** Section order in a fresh note and when appending missing sections. */
	sectionOrder: ['highlight', 'note', 'bookmark'] as ClippingType[],
	/** Alt text for the optional cover image rendered after frontmatter. */
	coverImageAlt: 'book-cover',
	truncatedLabel:
		'**[Clipping limit reached — Kindle did not save this highlight text]**',
	bookmarkLabel: 'Bookmark',
	calloutMarker: '[!quote]',
	quoteAttribution: '—',
};

/**
 * Windows reserved device names — invalid as a filename whether bare (e.g.
 * "CON") or with a trailing extension-like suffix (e.g. "CON.txt"). COM0 and
 * LPT0 are NOT reserved — only COM1-COM9 and LPT1-LPT9 are.
 */
const WINDOWS_RESERVED_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i;

/** Filesystems allow ~255 bytes; stay well under it, ".md" not included. */
const MAX_NAME_BYTES = 200;

/**
 * The filename for a new note: legal characters, no control characters, and at
 * most MAX_NAME_BYTES of UTF-8 (measured after the NFC step Obsidian applies).
 */
export function sanitizeFilename(name: string): string {
	return capBytes(
		legacyFilename(
			// eslint-disable-next-line no-control-regex -- stripping them is the point
			name.normalize('NFC').replace(/[\u0000-\u001f]/g, ' '),
		),
	);
}

/** Truncate on a character boundary; a hash keeps shared prefixes distinct. */
function capBytes(name: string): string {
	const encoder = new TextEncoder();
	if (encoder.encode(name).length <= MAX_NAME_BYTES) return name;
	const suffix = ` ${hashClipping(name, null, 'highlight', '')}`;
	let room = MAX_NAME_BYTES - suffix.length;
	let head = '';
	for (const char of name) {
		room -= encoder.encode(char).length;
		if (room < 0) break;
		head += char;
	}
	return head.trimEnd() + suffix;
}

/**
 * Filename rules without the control-character and length limits. Notes created
 * before those limits live under this name, so sync looks there first.
 */
export function legacyFilename(name: string): string {
	const cleaned = name
		.replace(/[\\/:*?"<>|#^[\]]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^\.+|[. ]+$/g, '');
	if (!WINDOWS_RESERVED_NAME.test(cleaned)) return cleaned;
	// A book titled exactly "Con" (or "Con.txt"-shaped) would otherwise fail
	// to create a file on Windows — insert a suffix before the first dot so
	// any dotted remainder is preserved rather than pushed to the end.
	const dotIndex = cleaned.indexOf('.');
	return dotIndex === -1
		? `${cleaned}_`
		: `${cleaned.slice(0, dotIndex)}_${cleaned.slice(dotIndex)}`;
}

/** True when a folder setting has a ".." segment and so could climb out. */
export function hasParentSegment(folder: string): boolean {
	return folder.split(/[\\/]/).some((segment) => segment.trim() === '..');
}

// YAML double-quoted scalars are a JSON superset, and Obsidian's frontmatter
// parser accepts JSON strings directly — so JSON.stringify is a valid (and
// more correct, e.g. control chars) YAML string encoder here.
function yamlString(value: string): string {
	// "<" as \u003c parses to the same value but leaves no "<%" in the file.
	return JSON.stringify(value).replace(/</g, '\\u003c');
}

/**
 * Clipping text comes from books and documents other people wrote. Escape only
 * what Obsidian or a plugin would load or run: HTML and Templater tags, images
 * and embeds, code (including Dataview queries), and %% comments. Links, tags
 * and emphasis still work.
 */
function defuse(text: string): string {
	return (
		text
			.replace(/\r\n?/g, '\n')
			// First, so a backslash in the text cannot cancel an escape below.
			.replace(/\\/g, '\\\\')
			.replace(/`|!(?=\[)/g, '\\$&')
			.replace(/~{3,}|%{2,}/g, (run) => run.replace(/./g, '\\$&'))
			// An entity: a bare URL just before "<" would swallow a backslash.
			.replace(/</g, '&lt;')
	);
}

function renderFrontmatter(book: Book): string {
	const lines = ['---', `title: ${yamlString(book.title)}`];
	if (book.authors.length > 0) {
		lines.push('author:');
		for (const author of book.authors) lines.push(`  - ${yamlString(author)}`);
	}
	lines.push('source: kindle');
	lines.push('tags: [books]');
	lines.push('---');
	return lines.join('\n');
}

function locationLabel(clipping: Clipping): string {
	const parts: string[] = [];
	if (clipping.page) parts.push(`Page ${clipping.page}`);
	if (clipping.location) parts.push(`Location ${clipping.location}`);
	return parts.join(', ');
}

/** Prefix every line so the whole text stays inside one blockquote. */
function blockquote(text: string): string {
	return text
		.split('\n')
		.map((line) => (line.trim() ? `> ${line}` : '>'))
		.join('\n');
}

/**
 * Render one clipping as Markdown. The style applies only to highlights with
 * text; everything else is always a bullet.
 */
export function renderClipping(
	clipping: Clipping,
	style: HighlightStyle = 'bullet',
): string {
	const label = defuse(locationLabel(clipping));
	const suffix = label ? ` (${label})` : '';
	if (clipping.truncated) {
		return `- ${TEMPLATE.truncatedLabel}${suffix}`;
	}
	if (clipping.type === 'bookmark') {
		return `- ${TEMPLATE.bookmarkLabel}${suffix}`;
	}
	const styled = clipping.type === 'highlight' && clipping.text !== '';
	if (styled && style === 'callout') {
		const title = label ? ` ${label}` : '';
		return blockquote(
			`${TEMPLATE.calloutMarker}${title}\n${defuse(clipping.text)}`,
		);
	}
	if (styled && style === 'quote') {
		// A quote that opens with "[!", nested or not, would be read as a callout.
		const text = defuse(clipping.text).replace(/^([> \t]*)\[!/, '$1\\[!');
		const attribution = label
			? `\n\n${TEMPLATE.quoteAttribution} ${label}`
			: '';
		return blockquote(text + attribution);
	}
	// Multi-line (paragraph) highlights: indent continuation lines so the
	// whole text stays inside one bullet.
	const text = defuse(clipping.text).replace(/\n/g, '\n  ');
	return `- ${text}${suffix}`;
}

function groupByType(clippings: Clipping[]): [ClippingType, Clipping[]][] {
	const buckets: Record<ClippingType, Clipping[]> = {
		highlight: [],
		note: [],
		bookmark: [],
	};
	for (const c of clippings) buckets[c.type].push(c);
	return TEMPLATE.sectionOrder
		.filter((type) => buckets[type].length > 0)
		.map((type) => [type, buckets[type]]);
}

/**
 * Bullets sit on consecutive lines. A blockquote needs a blank line on each
 * side, or Markdown merges it with its neighbors.
 */
function renderSection(clippings: Clipping[], style: HighlightStyle): string {
	let out = '';
	let previous = '';
	for (const clipping of clippings) {
		const block = renderClipping(clipping, style);
		if (previous) {
			out += isQuoted(previous) || isQuoted(block) ? '\n\n' : '\n';
		}
		out += block;
		previous = block;
	}
	return out;
}

function isQuoted(markdown: string): boolean {
	return markdown.startsWith('>');
}

/** Build a brand-new note: frontmatter plus one section per clipping type. */
export function buildNewNote(
	book: Book,
	clippings: Clipping[],
	style: HighlightStyle = 'bullet',
): string {
	const parts = [renderFrontmatter(book)];
	if (book.coverUrl) {
		parts.push(`![${TEMPLATE.coverImageAlt}](${book.coverUrl})`);
	}
	for (const [type, members] of groupByType(clippings)) {
		parts.push(
			`${TEMPLATE.headings[type]}\n\n${renderSection(members, style)}`,
		);
	}
	return parts.join('\n\n') + '\n';
}

/**
 * Append new clippings to an existing note, under their type's heading.
 * Everything already in the note is left byte-for-byte untouched except for
 * insertion points. If a section heading is missing (user deleted it, or the
 * book never had that type), the heading + clippings are appended at the end.
 */
export function appendToNote(
	existing: string,
	clippings: Clipping[],
	style: HighlightStyle = 'bullet',
): string {
	let content = existing;
	for (const [type, members] of groupByType(clippings)) {
		content = insertIntoSection(
			content,
			TEMPLATE.headings[type],
			renderSection(members, style),
		);
	}
	return content;
}

/**
 * Indexes of the lines in closed code fences, where "#" does not start a
 * heading. A fence that is never closed hides nothing.
 */
function fencedLines(lines: string[]): Set<number> {
	const fenced = new Set<number>();
	let open = -1;
	let marker = '';
	lines.forEach((line, i) => {
		const [, run, rest] = line.match(/^ {0,3}(`{3,}|~{3,})(.*)/) ?? [];
		if (!run) return;
		if (open === -1) {
			open = i;
			marker = run;
		} else if (run.startsWith(marker) && rest!.trim() === '') {
			for (let j = open; j <= i; j++) fenced.add(j);
			open = -1;
		}
	});
	return fenced;
}

function insertIntoSection(
	content: string,
	heading: string,
	section: string,
): string {
	const lines = content.split('\n');
	const fenced = fencedLines(lines);
	const headingIdx = lines.findIndex(
		(line, i) => !fenced.has(i) && line.trim() === heading,
	);
	if (headingIdx === -1) {
		// Section missing — append it at the end of the note.
		const base = content.replace(/\n*$/, '');
		return `${base}\n\n${heading}\n\n${section}\n`;
	}
	// Section ends at the next heading (any level) or EOF.
	let end = lines.length;
	for (let i = headingIdx + 1; i < lines.length; i++) {
		if (!fenced.has(i) && /^#{1,6}\s/.test(lines[i]!)) {
			end = i;
			break;
		}
	}
	// Insert after the last non-blank line of the section, preserving any
	// trailing blank lines that separate it from the next heading.
	let insertAt = end;
	while (insertAt > headingIdx + 1 && lines[insertAt - 1]!.trim() === '') {
		insertAt--;
	}
	const insertion = section.split('\n');
	const needsBlankBefore =
		insertAt === headingIdx + 1 || // empty section
		isQuoted(lines[insertAt - 1]!) ||
		isQuoted(insertion[0]!);
	const needsBlankAfter =
		isQuoted(insertion[insertion.length - 1]!) &&
		(lines[insertAt] ?? '').trim() !== '';
	if (needsBlankBefore) insertion.unshift('');
	if (needsBlankAfter) insertion.push('');
	lines.splice(insertAt, 0, ...insertion);
	return lines.join('\n');
}
