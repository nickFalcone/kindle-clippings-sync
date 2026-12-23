import { describe, expect, it } from 'vitest';
import {
	groupByBook,
	hashClipping,
	parseAuthors,
	parseClippings,
	parseKindleDate,
	splitTitleAuthor,
} from '../src/parser';

const SEP = '==========';

function entry(...lines: string[]): string {
	return lines.join('\n') + '\n' + SEP + '\n';
}

const HIGHLIGHT_WITH_PAGE = entry(
	'The Selfish Gene: 30th Anniversary Edition (Richard Dawkins)',
	'- Your Highlight on page 92 | location 1406-1407 | Added on Saturday, 26 March 2016 14:59:39',
	'',
	"Perhaps consciousness arises when the brain's simulation of the world becomes so complete that it must include a model of itself.",
);

const BOOKMARK = entry(
	'Fahrenheit 451 (Ray Bradbury)',
	'- Your Bookmark at location 346 | Added on Saturday, 26 March 2016 15:46:21',
	'',
);

const NOTE = entry(
	'Fahrenheit 451 (Ray Bradbury)',
	'- Your Note on page 45 | location 812 | Added on Saturday, 26 March 2016 16:02:11',
	'',
	'remember this for the essay',
);

describe('parseClippings — entry types', () => {
	it('parses a highlight with page, location range, and date', () => {
		const [c] = parseClippings(HIGHLIGHT_WITH_PAGE);
		expect(c).toBeDefined();
		expect(c!.type).toBe('highlight');
		expect(c!.bookKey).toBe(
			'The Selfish Gene: 30th Anniversary Edition (Richard Dawkins)',
		);
		expect(c!.title).toBe('The Selfish Gene: 30th Anniversary Edition');
		expect(c!.authors).toEqual(['Richard Dawkins']);
		expect(c!.page).toBe('92');
		expect(c!.location).toBe('1406-1407');
		expect(c!.addedAt).toBe('2016-03-26T14:59:39');
		expect(c!.text).toContain('Perhaps consciousness arises');
		expect(c!.truncated).toBe(false);
	});

	it('parses a bookmark with no body text', () => {
		const [c] = parseClippings(BOOKMARK);
		expect(c!.type).toBe('bookmark');
		expect(c!.text).toBe('');
		expect(c!.page).toBeNull();
		expect(c!.location).toBe('346');
	});

	it('parses a note', () => {
		const [c] = parseClippings(NOTE);
		expect(c!.type).toBe('note');
		expect(c!.text).toBe('remember this for the essay');
		expect(c!.page).toBe('45');
		expect(c!.location).toBe('812');
	});
});

describe('parseClippings — metadata variants', () => {
	it('handles a highlight with no page segment', () => {
		const [c] = parseClippings(
			entry(
				'Some Ebook (Jane Doe)',
				'- Your Highlight at location 1406-1407 | Added on Saturday, 26 March 2016 14:59:39',
				'',
				'text here',
			),
		);
		expect(c!.page).toBeNull();
		expect(c!.location).toBe('1406-1407');
	});

	it('handles a single-number (non-range) location', () => {
		const [c] = parseClippings(
			entry(
				'Some Ebook (Jane Doe)',
				'- Your Highlight at location 512 | Added on Saturday, 26 March 2016 14:59:39',
				'',
				'text here',
			),
		);
		expect(c!.location).toBe('512');
	});

	it('leaves addedAt null when the date format is unrecognized', () => {
		const [c] = parseClippings(
			entry(
				'Some Ebook (Jane Doe)',
				'- Your Highlight at location 512 | Added on 2035年1月1日 12:00:00',
				'',
				'text here',
			),
		);
		expect(c!.addedAt).toBeNull();
	});

	it('parses the US AM/PM date format', () => {
		expect(parseKindleDate('Wednesday, December 30, 2015 7:31:41 PM')).toBe(
			'2015-12-30T19:31:41',
		);
		expect(parseKindleDate('Wednesday, December 30, 2015 12:05:00 AM')).toBe(
			'2015-12-30T00:05:00',
		);
	});
});

describe('parseClippings — text edge cases', () => {
	it('preserves multi-line (paragraph) highlight text', () => {
		const [c] = parseClippings(
			entry(
				'Some Ebook (Jane Doe)',
				'- Your Highlight at location 100-110 | Added on Saturday, 26 March 2016 14:59:39',
				'',
				'First paragraph of the highlight.',
				'',
				'Second paragraph of the same highlight.',
			),
		);
		expect(c!.text).toBe(
			'First paragraph of the highlight.\n\nSecond paragraph of the same highlight.',
		);
	});

	it('flags clipping-limit stubs as truncated instead of dropping them', () => {
		const [c] = parseClippings(
			entry(
				'DRM Book (Someone)',
				'- Your Highlight on page 10 | location 150-151 | Added on Saturday, 26 March 2016 14:59:39',
				'',
				'<You have reached the clipping limit for this item>',
			),
		);
		expect(c).toBeDefined();
		expect(c!.truncated).toBe(true);
		expect(c!.text).toBe('');
	});

	it('strips a leading UTF-8 BOM', () => {
		const clippings = parseClippings('\uFEFF' + HIGHLIGHT_WITH_PAGE);
		expect(clippings).toHaveLength(1);
		expect(clippings[0]!.bookKey).toBe(
			'The Selfish Gene: 30th Anniversary Edition (Richard Dawkins)',
		);
	});

	it('handles CRLF line endings', () => {
		const clippings = parseClippings(
			HIGHLIGHT_WITH_PAGE.replace(/\n/g, '\r\n'),
		);
		expect(clippings).toHaveLength(1);
		expect(clippings[0]!.location).toBe('1406-1407');
	});

	it('skips malformed entries without throwing', () => {
		const clippings = parseClippings(
			'garbage without a metadata line\n' + SEP + '\n' + HIGHLIGHT_WITH_PAGE,
		);
		expect(clippings).toHaveLength(1);
	});
});

describe('parseClippings — dedupe', () => {
	it('collapses duplicate entries, keeping the most recent timestamp', () => {
		const older = entry(
			'Fahrenheit 451 (Ray Bradbury)',
			'- Your Highlight on page 45 | location 812-813 | Added on Saturday, 26 March 2016 16:02:11',
			'',
			'It was a pleasure to burn.',
		);
		const newer = entry(
			'Fahrenheit 451 (Ray Bradbury)',
			'- Your Highlight on page 45 | location 812-813 | Added on Sunday, 27 March 2016 09:00:00',
			'',
			'It was a pleasure to burn.',
		);
		const clippings = parseClippings(older + newer);
		expect(clippings).toHaveLength(1);
		expect(clippings[0]!.addedAt).toBe('2016-03-27T09:00:00');
	});

	it('collapses an edited on-device note to the latest version', () => {
		// Editing a note on the Kindle appends a new entry at the same
		// location — collapseDrafts keeps only the final state.
		const original = entry(
			'Fahrenheit 451 (Ray Bradbury)',
			'- Your Note on page 45 | location 812 | Added on Saturday, 26 March 2016 16:02:11',
			'',
			'remember this',
		);
		const edited = entry(
			'Fahrenheit 451 (Ray Bradbury)',
			'- Your Note on page 45 | location 812 | Added on Sunday, 27 March 2016 09:00:00',
			'',
			'remember this for the essay',
		);
		const clippings = parseClippings(original + edited);
		expect(clippings).toHaveLength(1);
		expect(clippings[0]!.text).toBe('remember this for the essay');
	});

	it('collapses highlight-resize drafts to the latest draft (real-device pattern)', () => {
		// Observed on a Paperwhite Signature Edition: resizing a highlight's
		// boundaries appends a new entry per adjustment, with overlapping
		// location ranges. Reconstruction of the location-238 cluster from
		// Ben Hogan's Five Lessons.
		const book = "Ben Hogan's Five Lessons (Hogan, Ben)";
		const drafts =
			entry(
				book,
				'- Your Highlight on page 3 | location 238-238 | Added on Tuesday, 1 July 2025 21:00:01',
				'',
				'With',
			) +
			entry(
				book,
				'- Your Highlight on page 3 | location 238-239 | Added on Tuesday, 1 July 2025 21:00:05',
				'',
				'With a defective grip, a golfer cannot hold the club securely at the top of the backswing—the club will fly out of control every time.',
			) +
			entry(
				book,
				'- Your Highlight on page 3 | location 238-240 | Added on Tuesday, 1 July 2025 21:00:12',
				'',
				'With a defective grip, a golfer cannot hold the club securely at the top of the backswing—the club will fly out of control every time. And if the club is not controlled by a proper grip, the power a golfer generates with his body never reaches the club through his hands on the downswing.',
			) +
			// A separate highlight further along must NOT be collapsed.
			entry(
				book,
				'- Your Highlight on page 3 | location 246-246 | Added on Tuesday, 1 July 2025 21:01:00',
				'',
				'In a good grip both hands act as one unit.',
			);
		const clippings = parseClippings(drafts);
		expect(clippings).toHaveLength(2);
		expect(clippings[0]!.location).toBe('238-240');
		expect(clippings[0]!.text).toContain('never reaches the club');
		expect(clippings[1]!.location).toBe('246-246');
	});

	it('keeps the latest draft even when a later edit shrank the highlight', () => {
		const book = 'Some Book (Someone)';
		const long = entry(
			book,
			'- Your Highlight at location 100-110 | Added on Tuesday, 1 July 2025 21:00:00',
			'',
			'A long passage that was later trimmed down by the reader.',
		);
		const short = entry(
			book,
			'- Your Highlight at location 100-104 | Added on Tuesday, 1 July 2025 21:00:30',
			'',
			'A long passage',
		);
		const clippings = parseClippings(long + short);
		expect(clippings).toHaveLength(1);
		expect(clippings[0]!.text).toBe('A long passage');
	});

	it('does not collapse a highlight and a note at the same location', () => {
		const book = 'Some Book (Someone)';
		const highlight = entry(
			book,
			'- Your Highlight at location 500-502 | Added on Tuesday, 1 July 2025 21:00:00',
			'',
			'the highlighted passage',
		);
		const note = entry(
			book,
			'- Your Note at location 501 | Added on Tuesday, 1 July 2025 21:00:10',
			'',
			'my thought about it',
		);
		expect(parseClippings(highlight + note)).toHaveLength(2);
	});

	it('does not collapse overlapping locations across different books', () => {
		const a = entry(
			'Book A (X)',
			'- Your Highlight at location 100-105 | Added on Tuesday, 1 July 2025 21:00:00',
			'',
			'text in book A',
		);
		const b = entry(
			'Book B (Y)',
			'- Your Highlight at location 100-105 | Added on Tuesday, 1 July 2025 21:00:10',
			'',
			'text in book B',
		);
		expect(parseClippings(a + b)).toHaveLength(2);
	});

	it('produces stable hashes', () => {
		expect(hashClipping('Book (A)', '1-2', 'highlight', 'text')).toBe(
			hashClipping('Book (A)', '1-2', 'highlight', 'text'),
		);
		expect(hashClipping('Book (A)', '1-2', 'highlight', 'text')).not.toBe(
			hashClipping('Book (A)', '1-3', 'highlight', 'text'),
		);
	});
});

describe('parseClippings — neighbouring highlights are not drafts', () => {
	const at = (location: string, minute: number, ...body: string[]) =>
		entry(
			'Book (A B)',
			`- Your Highlight at location ${location} | Added on Saturday, 26 March 2016 15:${String(minute).padStart(2, '0')}:00`,
			'',
			...body,
		);
	const STUB = '<You have reached the clipping limit for this item>';
	const texts = (raw: string) => parseClippings(raw).map((c) => c.text);

	it('keeps touching neighbours with different text', () => {
		const raw =
			at('132-136', 0, 'First sentence.') +
			at('136-140', 1, 'Second, unrelated.');
		expect(texts(raw)).toEqual(['First sentence.', 'Second, unrelated.']);
	});

	it('does not chain touching highlights into one cluster', () => {
		const raw =
			at('10-12', 0, 'Alpha passage.') +
			at('12-14', 1, 'Bravo passage.') +
			at('14-16', 2, 'Charlie passage.');
		expect(texts(raw)).toEqual([
			'Alpha passage.',
			'Bravo passage.',
			'Charlie passage.',
		]);
	});

	it('keeps only the later draft when both handles were dragged', () => {
		const raw =
			at('132-136', 0, 'one two three four five') +
			at('134-138', 1, 'three four five six seven');
		expect(texts(raw)).toEqual(['three four five six seven']);
	});

	it('keeps an older highlight that contains a newer short one', () => {
		const raw =
			at('132-136', 0, 'The nature of Love is patient.') +
			at('136-136', 1, 'Love');
		expect(texts(raw)).toEqual(['The nature of Love is patient.', 'Love']);
	});

	it('needs 10 characters before a newer highlight replaces one containing it', () => {
		const older = at('10-12', 0, 'abcdefghijklmnop');
		expect(texts(older + at('10-11', 1, 'abcdefghi'))).toHaveLength(2);
		expect(texts(older + at('10-11', 1, 'abcdefghij'))).toEqual([
			'abcdefghij',
		]);
	});

	it('ignores whitespace differences between drafts', () => {
		const raw =
			at('132-136', 0, 'one two', '', 'three') +
			at('132-137', 1, 'one two three four');
		expect(texts(raw)).toEqual(['one two three four']);
	});

	it('keeps two newer separate highlights inside an older wide one', () => {
		const raw =
			at('100-120', 0, 'A wide sweep over the whole section.') +
			at('102-104', 1, 'Early point.') +
			at('110-112', 2, 'Late point.');
		expect(texts(raw)).toEqual(
			expect.arrayContaining(['Early point.', 'Late point.']),
		);
	});

	it('never lets a newer stub drop a highlight with text', () => {
		const raw = at('50-55', 0, 'Real words.') + at('53-58', 1, STUB);
		expect(texts(raw)).toContain('Real words.');
	});

	it('drops an older stub overlapped by a newer highlight with text', () => {
		const raw = at('50-55', 0, STUB) + at('53-58', 1, 'Real words.');
		expect(texts(raw)).toEqual(['Real words.']);
	});

	it('keeps a newer stub that overlaps an older highlight with text', () => {
		const raw = at('50-55', 0, 'Real words.') + at('53-58', 1, STUB);
		expect(parseClippings(raw).map((c) => c.truncated)).toEqual([false, true]);
	});

	it('never lets a newer highlight drop an older note or bookmark', () => {
		const other = (type: string, ...body: string[]) =>
			entry(
				'Book (A B)',
				`- Your ${type} at location 53 | Added on Saturday, 26 March 2016 14:00:00`,
				'',
				...body,
			);
		const raw =
			other('Note', 'my thought') +
			other('Bookmark') +
			at('50-55', 0, 'Real words.');
		expect(parseClippings(raw).map((c) => c.type)).toEqual([
			'note',
			'bookmark',
			'highlight',
		]);
	});

	it('never lets a newer empty highlight drop one with text', () => {
		const raw = at('50-55', 0, 'Real words.') + at('53-58', 1, '');
		expect(texts(raw)).toContain('Real words.');
	});
});

describe('parseClippings — drafts are only matched by numeric location', () => {
	const at = (book: string, where: string, second: number, text: string) =>
		entry(
			book,
			`- Your Highlight ${where} | Added on Saturday, 26 March 2016 14:59:0${second}`,
			'',
			text,
		);

	it('keeps highlights without a location even when their text is related', () => {
		const texts = parseClippings(
			at('A (X)', 'on page 3', 1, 'the quick brown fox') +
				at('A (X)', 'on page 3', 2, 'the quick brown fox jumps'),
		).map((c) => c.text);
		expect(texts).toEqual(['the quick brown fox', 'the quick brown fox jumps']);
	});

	it('keeps a stub without a location beside a newer highlight', () => {
		const clippings = parseClippings(
			at(
				'A (X)',
				'on page 3',
				1,
				'<You have reached the clipping limit for this item>',
			) + at('A (X)', 'at location 5-6', 2, 'the quick brown fox'),
		);
		expect(clippings.map((c) => c.truncated)).toEqual([true, false]);
	});

	it('does not let a highlight drop an older stub in another book', () => {
		const clippings = parseClippings(
			at(
				'A (X)',
				'at location 5-6',
				1,
				'<You have reached the clipping limit for this item>',
			) + at('B (X)', 'at location 5-6', 2, 'the quick brown fox'),
		);
		expect(clippings.map((c) => c.bookKey)).toEqual(['A (X)', 'B (X)']);
	});
});

describe('title/author parsing', () => {
	it('uses the last parenthetical as author when the title has parens', () => {
		expect(
			splitTitleAuthor('Thinking (Fast and Slow) Redux (Daniel Kahneman)'),
		).toEqual({
			title: 'Thinking (Fast and Slow) Redux',
			authorRaw: 'Daniel Kahneman',
		});
	});

	it('handles a title with no author parenthetical', () => {
		expect(splitTitleAuthor('Some Untitled Manuscript')).toEqual({
			title: 'Some Untitled Manuscript',
			authorRaw: null,
		});
	});

	it('normalizes "Last, First"', () => {
		expect(parseAuthors('Dawkins, Richard')).toEqual(['Richard Dawkins']);
	});

	it('splits multiple authors on ";", "&", and "and"', () => {
		expect(parseAuthors('Tversky, Amos; Kahneman, Daniel')).toEqual([
			'Amos Tversky',
			'Daniel Kahneman',
		]);
		expect(parseAuthors('Larry Gonick & Mark Wheelis')).toEqual([
			'Larry Gonick',
			'Mark Wheelis',
		]);
		expect(parseAuthors('Larry Gonick and Mark Wheelis')).toEqual([
			'Larry Gonick',
			'Mark Wheelis',
		]);
	});
});

describe('groupByBook', () => {
	it('groups by exact bookKey across mixed entry types', () => {
		const books = groupByBook(
			parseClippings(HIGHLIGHT_WITH_PAGE + BOOKMARK + NOTE),
		);
		expect(books).toHaveLength(2);
		const fahrenheit = books.find(
			(b) => b.key === 'Fahrenheit 451 (Ray Bradbury)',
		);
		expect(fahrenheit!.clippings).toHaveLength(2);
		expect(fahrenheit!.title).toBe('Fahrenheit 451');
		expect(fahrenheit!.authors).toEqual(['Ray Bradbury']);
	});
});
