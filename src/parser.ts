import { Book, Clipping, ClippingType } from './types';

/**
 * Pure parser for Kindle's My Clippings.txt. No Obsidian or Node API
 * dependencies — raw text in, structured Clipping[] out.
 */

const ENTRY_SEPARATOR = /^==========\s*$/m;

/** Shortest shared run of text that marks two highlights as drafts. */
const MIN_SHARED_CHARS = 10;

const CLIPPING_LIMIT_RE =
	/<You have reached the clipping limit for this item>/i;

/**
 * Dedupe hash over (bookKey, location, type, text).
 *
 * Verified on a real device (2026-07-10): editing a highlight's boundaries
 * (and, by the same mechanism, editing a note) APPENDS a new entry with a
 * new timestamp and slightly different location range — the old drafts stay
 * in the file forever. Hash-level dedupe alone therefore keeps every draft,
 * because each has different text. collapseDrafts() below handles this by
 * dropping superseded drafts: overlapping location ranges, and for highlights
 * related text too. Note the remaining limitation: a draft that was
 * already synced before the edit stays in the note (output is append-only;
 * prior lines are never rewritten).
 */
export function hashClipping(
	bookKey: string,
	location: string | null,
	type: ClippingType,
	text: string,
): string {
	// cyrb53 by bryc https://github.com/bryc/code/blob/master/jshash/experimental/cyrb53.js
	// Small, fast, non-cryptographic; plenty for deduping a personal clippings file.
	const input = [bookKey, location ?? '', type, text].join(' ');
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < input.length; i++) {
		const ch = input.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 =
		Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
		Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 =
		Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
		Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	const value = 4294967296 * (2097151 & h2) + (h1 >>> 0);
	return value.toString(16).padStart(14, '0');
}

const MONTHS: Record<string, number> = {
	january: 1,
	february: 2,
	march: 3,
	april: 4,
	may: 5,
	june: 6,
	july: 7,
	august: 8,
	september: 9,
	october: 10,
	november: 11,
	december: 12,
};

/**
 * Parse the "Added on ..." value into an ISO local datetime. Kindle firmware
 * has used at least two formats; anything unrecognized returns null
 * (fail soft, never throw).
 */
export function parseKindleDate(raw: string): string | null {
	// EU/international: "Saturday, 26 March 2016 14:59:39"
	let m = raw.match(
		/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})/,
	);
	if (m) {
		const month = MONTHS[m[2]!.toLowerCase()];
		if (month) return toIso(+m[3]!, month, +m[1]!, +m[4]!, +m[5]!, +m[6]!);
	}
	// US: "Wednesday, December 30, 2015 7:31:41 PM"
	m = raw.match(
		/([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM)/i,
	);
	if (m) {
		const month = MONTHS[m[1]!.toLowerCase()];
		if (month) {
			let hour = +m[4]! % 12;
			if (m[7]!.toUpperCase() === 'PM') hour += 12;
			return toIso(+m[3]!, month, +m[2]!, hour, +m[5]!, +m[6]!);
		}
	}
	return null;
}

// Other Kindle languages. The wording comes from open-source projects and has
// not been checked on real devices (see README). Checked in this order.
const LOCALIZED_KINDS: [ClippingType, RegExp][] = [
	['bookmark', /marcador|lesezeichen|signet|ブックマーク|书签|書籤/i],
	[
		'highlight',
		/subrayado|markierung|surlignement|destaque|ハイライト|标注|標註/i,
	],
	['note', /\b(?:nota|notiz|note)\b|メモ|笔记|筆記/i],
];
const LOCALIZED_LOCATION =
	/(?:posici[oó]n|ubicaci[oó]n|position|emplacement|posi[cç][aã]o|位置)\s*(?:No\.|#)?\s*(\d+(?:-\d+)?)/i;
const LOCALIZED_PAGE = /(?:p[aá]gina|seite|page)\s+(\d+(?:-\d+)?|[ivxlcdm]+)\b/i;
const CJK_PAGE = /(\d+(?:-\d+)?)\s*(?:ページ|页|頁)/;
const LOCALIZED_DATE =
	/(\d{1,2})(?:\.|er)?\s+(?:de\s+)?(\p{L}+)\s+(?:de\s+)?(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})(?:\s*([ap])\.?\s*m\b)?/iu;
const CJK_DATE =
	/(\d{4})年(\d{1,2})月(\d{1,2})日\D*?(上午|下午|午前|午後)?\s*(\d{1,2}):(\d{2}):(\d{2})/;

/**
 * Lines that share a word like "note" or "nota" with a supported language but
 * whose location we cannot read: Italian, and the older English "- Note on
 * Page 5 | Loc. 88 | Added on ...". The hash includes the location, so
 * importing these without one would duplicate them once they are supported.
 */
const UNSUPPORTED_META = /\bposizione\b|\|\s*(?:Added on|Aggiunto)\b/i;

/** No name means different months in different languages. */
const LOCALIZED_MONTHS = new Map(
	[
		'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre',
		'januar februar märz april mai juni juli august september oktober november dezember',
		'janvier février mars avril mai juin juillet août septembre octobre novembre décembre',
		'janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro',
	].flatMap((names) =>
		names.split(' ').map((name, i): [string, number] => [name, i + 1]),
	),
);

function parseLocalizedDate(raw: string): string | null {
	let m = raw.match(CJK_DATE);
	if (m) {
		let hour = +m[5]!;
		// Without a marker the time is already 24-hour.
		if (m[4]) {
			hour %= 12;
			if (m[4] === '下午' || m[4] === '午後') hour += 12;
		}
		return toIso(+m[1]!, +m[2]!, +m[3]!, hour, +m[6]!, +m[7]!);
	}
	m = raw.match(LOCALIZED_DATE);
	const month = m && LOCALIZED_MONTHS.get(m[2]!.toLowerCase());
	if (!m || !month) return null;
	let hour = +m[4]!;
	if (m[7]) {
		hour %= 12;
		if (m[7].toLowerCase() === 'p') hour += 12;
	}
	return toIso(+m[3]!, month, +m[1]!, hour, +m[5]!, +m[6]!);
}

function toIso(
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	second: number,
): string | null {
	if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23) return null;
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/**
 * Split "Title (Author String)" — the LAST parenthetical is the author, so
 * titles that themselves contain parentheses are handled.
 */
export function splitTitleAuthor(bookKey: string): {
	title: string;
	authorRaw: string | null;
} {
	const m = bookKey.match(/^(.*)\(([^()]*)\)\s*$/);
	if (m && m[1]!.trim()) {
		return { title: m[1]!.trim(), authorRaw: m[2]!.trim() || null };
	}
	return { title: bookKey.trim(), authorRaw: null };
}

/**
 * Normalize an author string into a list. Deliberately a loose heuristic
 * (see spec): split on ";" / "&" / " and ", flip a single "Last, First"
 * comma. The raw string is always preserved on the Clipping as a fallback.
 */
export function parseAuthors(raw: string | null): string[] {
	if (!raw) return [];
	return raw
		.split(/;|&|\band\b/i)
		.map((part) => flipLastFirst(part.trim()))
		.filter(Boolean);
}

function flipLastFirst(name: string): string {
	const pieces = name.split(',').map((p) => p.trim());
	if (pieces.length === 2 && pieces[0] && pieces[1]) {
		return `${pieces[1]} ${pieces[0]}`;
	}
	return name;
}

interface RawEntry {
	bookKey: string;
	/** Trimmed metadata line; empty when the entry has none. */
	metaLine: string;
	/** Everything after the metadata line. */
	body: string;
}

/** Split the file into entries. Chunks with no text at all are left out. */
function splitEntries(raw: string): RawEntry[] {
	const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
	const entries: RawEntry[] = [];
	for (const chunk of text.split(ENTRY_SEPARATOR)) {
		const lines = chunk.split('\n');
		// Skip leading blank lines (the separator leaves one behind).
		let i = 0;
		while (i < lines.length && lines[i]!.trim() === '') i++;
		if (i >= lines.length) continue;

		const bookKey = lines[i]!.trim();
		i++;
		while (i < lines.length && lines[i]!.trim() === '') i++;
		const metaLine = i < lines.length ? lines[i]!.trim() : '';
		entries.push({ bookKey, metaLine, body: lines.slice(i + 1).join('\n') });
	}
	return entries;
}

/**
 * How many entries look like clippings (a title, then a line starting with
 * "-") but are in a language or format parseClippings() cannot read.
 */
export function countUnrecognized(raw: string): number {
	return splitEntries(raw).filter(
		({ metaLine }) => metaLine.startsWith('-') && !parseMeta(metaLine),
	).length;
}

/**
 * Parse the full contents of My Clippings.txt. Strips a leading UTF-8 BOM,
 * normalizes line endings, dedupes exact duplicates by hash, then collapses
 * edit "drafts" (see collapseDrafts) so each highlight/note appears once,
 * in its final on-device state.
 */
export function parseClippings(raw: string): Clipping[] {
	const byHash = new Map<string, Clipping>();
	for (const entry of splitEntries(raw)) {
		const clipping = parseEntry(entry);
		if (!clipping) continue;
		const prev = byHash.get(clipping.hash);
		if (!prev || isNewer(clipping, prev)) byHash.set(clipping.hash, clipping);
	}
	return collapseDrafts([...byHash.values()]);
}

function isNewer(a: Clipping, b: Clipping): boolean {
	if (a.addedAt && b.addedAt) return a.addedAt > b.addedAt;
	return true; // unparseable dates: later file position wins
}

/** "1406-1407" -> [1406, 1407]; "512" -> [512, 512]; unparseable -> null. */
function locationRange(location: string | null): [number, number] | null {
	if (!location) return null;
	const m = location.match(/^(\d+)(?:-(\d+))?$/);
	if (!m) return null;
	const start = Number(m[1]);
	const end = m[2] ? Number(m[2]) : start;
	return end >= start ? [start, end] : [start, start];
}

/**
 * Collapse edit drafts: adjusting a highlight's boundaries (or editing a
 * note) on-device appends a NEW entry with an overlapping location range —
 * the clippings file is a journal of every intermediate state, while the
 * device (and Amazon's cloud notebook) show only the final one.
 *
 * Locations are coarse, so separate highlights often share a boundary
 * location. For highlights with text, overlap alone is therefore not enough:
 * going newest to oldest (by timestamp, falling back to file order), an entry
 * is dropped only if an already-kept entry in the same book overlaps it AND
 * has related text. Comparing against kept entries only stops chaining.
 *
 * Everything else (notes, bookmarks, clipping-limit stubs, empty highlights)
 * has no text to compare, or text an edit may rewrite entirely, so it is
 * clustered by location alone. None of it can drop a highlight with text, but
 * a newer highlight with text does replace a stub or empty highlight.
 * Entries without a numeric location pass through untouched.
 */
export function collapseDrafts(clippings: Clipping[]): Clipping[] {
	const hasText = (c: Clipping) =>
		c.type === 'highlight' && !c.truncated && c.text !== '';
	const order = new Map(clippings.map((c, i) => [c, i]));
	const at = (clipping: Clipping) => ({ clipping, index: order.get(clipping)! });

	const kept: Clipping[] = [];
	// Kept highlights that can supersede another entry, by book. Range and
	// comparable text are computed once per clipping: this file only grows,
	// and doing that work per compared pair dominated large syncs.
	const keptByBook = new Map<string, KeptHighlight[]>();
	const newestFirst = clippings
		.filter(hasText)
		.sort((a, b) => (isLaterDraft(at(a), at(b)) ? -1 : 1));
	for (const c of newestFirst) {
		const range = locationRange(c.location);
		if (!range) {
			kept.push(c); // overlaps nothing
			continue;
		}
		let book = keptByBook.get(c.bookKey);
		if (!book) {
			book = [];
			keptByBook.set(c.bookKey, book);
		}
		const text = comparableText(c.text);
		const superseded = book.some(
			(n) => rangesOverlap(n.range, range) && sharesText(n.text, text),
		);
		if (superseded) continue;
		kept.push(c);
		book.push({ clipping: c, range, text });
	}

	const rest = collapseByLocation(
		clippings.filter((c) => !hasText(c)),
	).filter((c) => {
		if (c.type !== 'highlight') return true;
		const range = locationRange(c.location);
		if (!range) return true;
		return !keptByBook
			.get(c.bookKey)
			?.some(
				(n) =>
					rangesOverlap(n.range, range) &&
					isLaterDraft(at(n.clipping), at(c)),
			);
	});

	// Preserve original file order in the output.
	return [...kept, ...rest].sort((a, b) => order.get(a)! - order.get(b)!);
}

interface KeptHighlight {
	clipping: Clipping;
	range: [number, number];
	/** Output of comparableText(). */
	text: string;
}

function rangesOverlap(a: [number, number], b: [number, number]): boolean {
	return a[0] <= b[1] && b[0] <= a[1];
}

/** Whitespace differs between drafts, so it is ignored when comparing. */
function comparableText(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

/**
 * The newer text contains the older (the highlight grew), the older contains
 * the newer (it shrank), or they overlap end to start (both handles moved).
 * A short newer highlight inside an older one is more likely a separate
 * highlight of a single word than a shrink, so only the growing case has no
 * minimum length: drafts caught mid-drag can be one word.
 * Takes comparableText() output.
 */
function sharesText(newer: string, older: string): boolean {
	return (
		newer.includes(older) ||
		(newer.length >= MIN_SHARED_CHARS && older.includes(newer)) ||
		overlapsEnd(newer, older) ||
		overlapsEnd(older, newer)
	);
}

/** The end of `head` is the start of `tail`, for MIN_SHARED_CHARS or more. */
function overlapsEnd(head: string, tail: string): boolean {
	for (let n = Math.min(head.length, tail.length); n >= MIN_SHARED_CHARS; n--) {
		if (head.endsWith(tail.slice(0, n))) return true;
	}
	return false;
}

/** Keep the latest entry of each same-book/same-type overlapping cluster. */
function collapseByLocation(clippings: Clipping[]): Clipping[] {
	type Entry = { clipping: Clipping; range: [number, number]; index: number };
	const groups = new Map<string, Entry[]>();
	const passthrough: { clipping: Clipping; index: number }[] = [];

	clippings.forEach((clipping, index) => {
		const range = locationRange(clipping.location);
		if (!range) {
			passthrough.push({ clipping, index });
			return;
		}
		const key = `${clipping.bookKey} ${clipping.type}`;
		let group = groups.get(key);
		if (!group) {
			group = [];
			groups.set(key, group);
		}
		group.push({ clipping, range, index });
	});

	const winners: { clipping: Clipping; index: number }[] = [...passthrough];
	for (const group of groups.values()) {
		group.sort((a, b) => a.range[0] - b.range[0] || a.range[1] - b.range[1]);
		let cluster: Entry[] = [];
		let clusterEnd = -Infinity;
		const flush = () => {
			if (cluster.length === 0) return;
			const latest = cluster.reduce((best, e) =>
				isLaterDraft(e, best) ? e : best,
			);
			winners.push({ clipping: latest.clipping, index: latest.index });
		};
		for (const entry of group) {
			if (entry.range[0] > clusterEnd) {
				flush();
				cluster = [];
				clusterEnd = -Infinity;
			}
			cluster.push(entry);
			clusterEnd = Math.max(clusterEnd, entry.range[1]);
		}
		flush();
	}

	// Preserve original file order in the output.
	winners.sort((a, b) => a.index - b.index);
	return winners.map((w) => w.clipping);
}

function isLaterDraft(
	a: { clipping: Clipping; index: number },
	b: { clipping: Clipping; index: number },
): boolean {
	const at = a.clipping.addedAt;
	const bt = b.clipping.addedAt;
	if (at && bt && at !== bt) return at > bt;
	return a.index > b.index;
}

type Meta = Pick<Clipping, 'type' | 'page' | 'location' | 'addedAt'>;

/**
 * Read a metadata line in any supported language. English goes first and
 * must keep its exact output: a changed hash re-imports existing highlights.
 */
function parseMeta(metaLine: string): Meta | null {
	return parseEnglishMeta(metaLine) ?? parseLocalizedMeta(metaLine);
}

function parseLocalizedMeta(metaLine: string): Meta | null {
	const dateStart = metaLine.lastIndexOf('|');
	if (!metaLine.startsWith('-') || dateStart === -1) return null;
	if (UNSUPPORTED_META.test(metaLine)) return null;
	const head = metaLine.slice(0, dateStart);
	const type = LOCALIZED_KINDS.find(([, words]) => words.test(head))?.[0];
	if (!type) return null;
	const page = head.match(LOCALIZED_PAGE) ?? head.match(CJK_PAGE);
	const location = head.match(LOCALIZED_LOCATION)?.[1] ?? null;
	// A number that is neither page nor location is a location in wording we
	// don't know ("Pos. 760-62"). Importing without it would change the hash,
	// and so duplicate the entry, once that wording is supported.
	if (!location && /\d/.test(page ? head.replace(page[0], '') : head)) {
		return null;
	}
	return {
		type,
		page: page?.[1] ?? null,
		location,
		addedAt: parseLocalizedDate(metaLine.slice(dateStart + 1)),
	};
}

function parseEnglishMeta(metaLine: string): Meta | null {
	const typeMatch = metaLine.match(/^-\s*Your\s+(Highlight|Note|Bookmark)\b/i);
	if (!typeMatch) return null;
	const type = typeMatch[1]!.toLowerCase() as ClippingType;

	// Metadata segments are pipe-separated; page/location/date can each be
	// absent, and page may live inside the first segment ("on page 92").
	let page: string | null = null;
	let location: string | null = null;
	let addedAt: string | null = null;
	for (const seg of metaLine.split('|')) {
		const trimmed = seg.trim();
		const added = trimmed.match(/^Added on\s+(.+)$/i);
		if (added) {
			addedAt = parseKindleDate(added[1]!.trim());
			continue;
		}
		const pageMatch = trimmed.match(/\bpage\s+(.+)$/i);
		if (pageMatch && page === null) {
			page = pageMatch[1]!.trim();
			continue;
		}
		const locMatch = trimmed.match(/\blocation\s+(.+)$/i);
		if (locMatch && location === null) location = locMatch[1]!.trim();
	}

	return { type, page, location, addedAt };
}

function parseEntry(entry: RawEntry): Clipping | null {
	const { bookKey, metaLine } = entry;
	const meta = parseMeta(metaLine);
	if (!meta) return null; // malformed or unsupported — skip, don't throw
	const { type, page, location, addedAt } = meta;

	// Trimmed at the edges but with internal newlines preserved (paragraph
	// highlights are real).
	const body = entry.body.trim();
	const truncated = CLIPPING_LIMIT_RE.test(body);
	const text = truncated || type === 'bookmark' ? '' : body;

	const { title, authorRaw } = splitTitleAuthor(bookKey);
	return {
		bookKey,
		title,
		authors: parseAuthors(authorRaw),
		type,
		page,
		location,
		addedAt,
		text,
		truncated,
		hash: hashClipping(
			bookKey,
			location,
			type,
			truncated ? '<truncated>' : text,
		),
	};
}

/** Group parsed clippings by their exact bookKey, preserving file order. */
export function groupByBook(clippings: Clipping[]): Book[] {
	const books = new Map<string, Book>();
	for (const clipping of clippings) {
		let book = books.get(clipping.bookKey);
		if (!book) {
			book = {
				key: clipping.bookKey,
				title: clipping.title,
				authors: clipping.authors,
				clippings: [],
			};
			books.set(clipping.bookKey, book);
		}
		book.clippings.push(clipping);
	}
	return [...books.values()];
}
