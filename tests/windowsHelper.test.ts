import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Drives the real scripts/kindle-sync.ps1 under Windows PowerShell, with the
 * device lookups faked by tests/fixtures/kindle-sync-harness.ps1. Runs on
 * Windows and in WSL; skipped where powershell.exe does not exist.
 *
 * The fakes encode assumptions about what Windows reports, so they do not
 * replace the hardware checks in LOCAL-DEV.md.
 */

interface Drive {
	id: string;
	/** Win32_LogicalDisk.DriveType: 2 = removable, 3 = fixed. */
	type: number;
	/** Device parent of each physical disk behind the volume. */
	parents: string[];
	file?: string;
	/** Path on the drive to replace with a link to a folder holding the file. */
	link?: 'documents' | 'documents\\My Clippings.txt';
	/** Holds a folder named My Clippings.txt instead of the file. */
	folder?: boolean;
	/** Has an `Android` folder at its root. */
	android?: boolean;
	fail?:
		| 'no-partition'
		| 'no-disk'
		| 'parent-throws'
		| 'parent-errors'
		| 'parent-empty';
}

/** An entry under This PC. */
interface ShellItem {
	name: string;
	path: string;
	fs: boolean;
	file?: string;
	/** Holds a folder named My Clippings.txt; an 'unreported' one is not listed as a folder. */
	folder?: 'reported' | 'unreported';
	/** Where on the internal storage the file is; default `documents`. */
	location?: string;
	/** The storage with an `Android` folder at its root. */
	android?: 'Internal Storage' | 'SD Card';
}

interface Scenario {
	drives?: Drive[];
	items?: ShellItem[];
	/** What is at the destination before the run; a previous copy by default. */
	dest?: 'absent' | 'folder';
}

const THIS_PC = '::{20D04FE0-3AEA-1069-A2D8-08002B30309D}';
const WPD = '{6ac27878-a6fa-4155-ba85-f98f491d4f33}';
const AMAZON = 'USB\\VID_1949&PID_0004\\SERIAL';
const FIRST_FIRE = 'USB\\VID_1949&PID_0006\\SERIAL';
const STICK = 'USB\\VID_0951&PID_1666\\SERIAL';

const amazonPath = (pid: string) =>
	`${THIS_PC}\\\\\\?\\usb#vid_1949&pid_${pid}#serial#${WPD}`;

const kindle = (over: Partial<ShellItem> = {}): ShellItem => ({
	name: 'Kindle Paperwhite',
	path: amazonPath('9981'),
	fs: false,
	file: 'from kindle',
	...over,
});

const tablet = (over: Partial<ShellItem> = {}): ShellItem =>
	kindle({ name: 'Fire HD', path: amazonPath('0331'), file: 'from tablet', ...over });

const drive = (over: Partial<Drive> = {}): Drive => ({
	id: 'K:',
	type: 2,
	parents: [STICK],
	file: 'from drive',
	...over,
});

const hasPowerShell =
	spawnSync('powershell.exe', ['-NoProfile', '-Command', 'exit 0']).status === 0;

function windowsPath(relative: string): string {
	const path = fileURLToPath(new URL(relative, import.meta.url));
	if (process.platform === 'win32') return path;
	return execFileSync('wslpath', ['-w', path], { encoding: 'utf8' }).trim();
}

const harness = hasPowerShell ? windowsPath('./fixtures/kindle-sync-harness.ps1') : '';
const script = hasPowerShell ? windowsPath('../scripts/kindle-sync.ps1') : '';

interface Result {
	code: number;
	/** Content of the destination, or null if it is not a file. */
	dest: string | null;
	/** Names of everything under the output folder; folders end in a backslash. */
	left: string[];
	stdout: string;
	stderr: string;
}

function run({ drives = [], items = [], dest }: Scenario): Promise<Result> {
	const scenario = Buffer.from(JSON.stringify({ drives, items, dest })).toString('base64');
	const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harness];
	args.push('-Script', script, '-ScenarioBase64', scenario);
	return new Promise((resolve, reject) => {
		execFile('powershell.exe', args, { encoding: 'utf8' }, (_error, stdout, stderr) => {
			const line = stdout.split(/\r?\n/).find((l) => l.startsWith('RESULT:'));
			if (!line) {
				reject(new Error(`harness failed:\n${stdout}\n${stderr}`));
				return;
			}
			const result = JSON.parse(line.slice('RESULT:'.length)) as Omit<Result, 'stdout' | 'stderr'>;
			resolve({ ...result, stdout, stderr });
		});
	});
}

function expectRejected(result: Result) {
	expect(result.stderr).toContain('no Kindle found');
	expect(result.dest).toBe('previous copy');
	expect(result.code).toBe(1);
}

function expectImported(result: Result, content: string) {
	expect(result.dest).toBe(content);
	expect(result.code).toBe(0);
}

// Each run is its own process and temp folder, so they can overlap.
describe.skipIf(!hasPowerShell).concurrent('kindle-sync.ps1', { timeout: 60_000 }, () => {
	it('reports an error as one readable line with a single prefix', async () => {
		expect((await run({})).stderr.trim()).toBe(
			'kindle-sync: no Kindle found - is it plugged in, awake, and its connect prompt accepted?',
		);
	});

	describe('drive letters', () => {
		it.each([2, 3])('imports from an Amazon drive of type %i', async (type) => {
			expectImported(await run({ drives: [drive({ type, parents: [AMAZON] })] }), 'from drive');
		});

		it('rejects a USB stick holding the file and says so once', async () => {
			const result = await run({ drives: [drive()] });
			expectRejected(result);
			// The pull is retried; the notice should not repeat the line.
			expect(result.stderr.match(/ignoring K:/g)).toHaveLength(1);
		});

		it('prefers the MTP Kindle over a USB stick holding the file', async () => {
			const result = await run({ drives: [drive()], items: [kindle()] });
			expectImported(result, 'from kindle');
			expect(result.stderr).toContain('ignoring K:');
		});

		it('rejects a drive that only looks like a Kindle under This PC', async () => {
			expectRejected(
				await run({
					drives: [drive({ type: 3 })],
					items: [{ name: 'Kindle (K:)', path: 'K:\\', fs: true, file: 'from drive' }],
				}),
			);
		});

		it.each([
			'no-partition',
			'no-disk',
			'parent-throws',
			'parent-errors',
			'parent-empty',
		] as const)('rejects a drive when the identity lookup fails: %s', async (fail) => {
			expectRejected(await run({ drives: [drive({ parents: [AMAZON], fail })] }));
		});

		it('rejects a volume only partly on an Amazon disk', async () => {
			expectRejected(await run({ drives: [drive({ parents: [AMAZON, STICK] })] }));
		});

		// A link can lead to a network share, and following it signs in there. The
		// notice would show that the file was found through the link.
		it.each(['documents', 'documents\\My Clippings.txt'] as const)(
			'does not follow a link on a USB stick: %s',
			async (link) => {
				const result = await run({ drives: [drive({ link })] });
				expectRejected(result);
				expect(result.stderr).not.toContain('ignoring K:');
			},
		);

		it('does not follow a link on an Amazon drive', async () => {
			const result = await run({ drives: [drive({ parents: [AMAZON], link: 'documents' })] });
			expect(result.stderr).toContain("'My Clippings.txt' not found on device");
			expect(result.dest).toBe('previous copy');
			expect(result.code).toBe(1);
		});

		it('does not match the vendor ID elsewhere in the parent ID', async () => {
			expectRejected(
				await run({ drives: [drive({ parents: ['USB\\VID_0951&PID_1666\\USB\\VID_1949&'] })] }),
			);
		});
	});

	describe('This PC items', () => {
		it('imports from an MTP Kindle, whatever its name or path case', async () => {
			const { path } = kindle();
			expectImported(
				await run({ items: [kindle({ name: 'Bedside', path: path.toUpperCase() })] }),
				'from kindle',
			);
		});

		it.each<[string, Partial<ShellItem>]>([
			['a phone', { path: `${THIS_PC}\\\\\\?\\usb#vid_18d1&pid_4ee1#serial#${WPD}` }],
			['a folder', { path: 'C:\\Users\\me\\Kindle', fs: true }],
			['a folder with a device-like path', { path: 'C:\\usb#vid_1949&pid_9981', fs: true }],
			['a network location', { path: 'ftp://host/usb#vid_1949&pid_9981' }],
			// Network devices are listed too, and choose their own uuid.
			['a network device', { path: `${THIS_PC}\\uuid:usb#vid_1949&pid_9981` }],
		])('rejects %s named Kindle and holding the file', async (_label, over) => {
			expectRejected(await run({ items: [kindle({ name: 'Kindle', ...over })] }));
		});
	});

	describe('Fire tablets holding the file', () => {
		it.each<[string, ShellItem]>([
			['product ID', tablet()],
			['unlisted product ID', tablet({ path: amazonPath('0abc') })],
			['Android folder', tablet({ path: amazonPath('9999'), android: 'Internal Storage' })],
			['Android folder on a card', tablet({ path: amazonPath('9999'), android: 'SD Card' })],
		])('rejects an MTP tablet by its %s and says so once', async (_label, item) => {
			const result = await run({ items: [item] });
			expectRejected(result);
			expect(result.stderr.match(/ignoring My Clippings.txt on Fire HD/g)).toHaveLength(1);
		});

		it.each<[string, Partial<Drive>]>([
			['product ID', { parents: [FIRST_FIRE] }],
			['Android folder', { parents: [AMAZON], android: true }],
		])('rejects a tablet with a drive letter by its %s', async (_label, over) => {
			const result = await run({ drives: [drive(over)] });
			expectRejected(result);
			expect(result.stderr).toContain('ignoring K:');
		});

		it('skips the tablets for the Kindle listed after them', async () => {
			expectImported(
				await run({ drives: [drive({ parents: [FIRST_FIRE] })], items: [tablet(), kindle()] }),
				'from kindle',
			);
		});
	});

	it.each(['Documents', 'Download', 'Download\\documents'])(
		'ignores a file in %s on an MTP device',
		async (location) => {
			const result = await run({ items: [kindle({ location })] });
			expect(result.stderr).toContain("'My Clippings.txt' not found on device");
			expect(result.dest).toBe('previous copy');
			expect(result.code).toBe(1);
		},
	);

	it('imports from the first of two Kindles holding the file and names it', async () => {
		const result = await run({
			items: [kindle({ name: 'Bedside', file: 'from first' }), kindle({ file: 'from second' })],
		});
		expectImported(result, 'from first');
		expect(result.stdout).toContain('Fetching My Clippings.txt from Bedside (MTP)');
	});

	it('imports from an MTP Kindle with a product ID that Kindles use as a drive', async () => {
		expectImported(await run({ items: [kindle({ path: amazonPath('0004') })] }), 'from kindle');
	});

	describe('Amazon devices without the file', () => {
		it.each<[string, Scenario]>([
			['MTP', { items: [kindle({ file: undefined })] }],
			['drive letter', { drives: [drive({ parents: [AMAZON], file: undefined })] }],
		])('reports the missing file, not a missing Kindle: %s', async (_label, scenario) => {
			const result = await run(scenario);
			expect(result.stderr).toContain("'My Clippings.txt' not found on device");
			expect(result.dest).toBe('previous copy');
			expect(result.code).toBe(1);
		});

		it('skips a Fire tablet without the file for the Kindle that has it', async () => {
			expectImported(
				await run({ items: [kindle({ name: 'Kindle Fire', file: undefined }), kindle()] }),
				'from kindle',
			);
		});

		it('skips an Amazon drive without the file for the MTP Kindle that has it', async () => {
			expectImported(
				await run({
					drives: [drive({ parents: [AMAZON], file: undefined })],
					items: [kindle()],
				}),
				'from kindle',
			);
		});
	});

	describe('a folder named My Clippings.txt', () => {
		const folderDrive = drive({ parents: [AMAZON], file: undefined, folder: true });

		it.each<[string, Scenario]>([
			['MTP', { items: [kindle({ file: undefined, folder: 'reported' })] }],
			['drive letter', { drives: [folderDrive] }],
		])('is not installed as the clippings file: %s', async (_label, scenario) => {
			const result = await run({ ...scenario, dest: 'absent' });
			expect(result.stderr).toContain("'My Clippings.txt' not found on device");
			expect(result.left).toEqual([]);
			expect(result.code).toBe(1);
		});

		it('is not installed when MTP lists it as a file', async () => {
			const result = await run({
				items: [kindle({ file: undefined, folder: 'unreported' })],
				dest: 'absent',
			});
			expect(result.stderr).toContain('MTP copy did not produce a file');
			expect(result.left).toEqual([]);
			expect(result.code).toBe(1);
		});

		it('is passed over for the file on the same device', async () => {
			expectImported(
				await run({ items: [kindle({ folder: 'reported' })], dest: 'absent' }),
				'from kindle',
			);
		});

		it('is passed over on a drive for the MTP Kindle that has the file', async () => {
			expectImported(
				await run({ drives: [folderDrive], items: [kindle()], dest: 'absent' }),
				'from kindle',
			);
		});

		it('is reported when it is already at the destination', async () => {
			const result = await run({ items: [kindle()], dest: 'folder' });
			expect(result.stderr).toContain('is a folder, not a file');
			expect(result.left).toEqual(['My Clippings.txt\\']);
			expect(result.code).toBe(1);
		});
	});
});

// Windows PowerShell 5.1 reads a BOM-less script as ANSI, which garbles anything
// else in a message.
it.each(['kindle-sync.ps1', 'install-windows.ps1'])('%s is ASCII only', (name) => {
	const source = readFileSync(new URL(`../scripts/${name}`, import.meta.url), 'utf8');
	expect(source.match(/.*[^\t\r\n -~].*/g) ?? []).toEqual([]);
});
