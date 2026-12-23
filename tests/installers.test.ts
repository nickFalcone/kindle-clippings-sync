import { execFile, spawnSync } from 'node:child_process';
import {
	chmodSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * Runs the real installers in temp folders, with everything that would touch
 * the machine or the network faked. They do not prove that mtp-pull compiles
 * on a Mac or that GitHub serves the files.
 */

const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
const read = (path: string) => readFileSync(path, 'utf8');

describe.skipIf(process.platform === 'win32')('install-macos.sh', () => {
	const script = join(scripts, 'install-macos.sh');
	let root: string;
	let fakes: string;
	let bin: string;
	let temp: string;

	function fake(name: string, body: string) {
		const path = join(fakes, name);
		writeFileSync(path, `#!/bin/bash\necho "${name} $*" >> "$ROOT/log"\n${body}\n`);
		chmodSync(path, 0o755);
	}

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'install-macos-'));
		fakes = join(root, 'fakes');
		bin = join(root, 'brew', 'bin');
		temp = join(root, 'tmp');
		for (const dir of [fakes, bin, temp]) mkdirSync(dir, { recursive: true });
		writeFileSync(join(root, 'log'), '');
		fake('uname', 'echo Darwin');
		fake('xcode-select', 'exit 0');
		fake(
			'brew',
			`case "$1" in
	--prefix) echo "$ROOT/brew" ;;
	list) [ -e "$ROOT/libmtp" ] ;;
	install) touch "$ROOT/libmtp" ;;
esac`,
		);
		fake('cc', 'while [ $# -gt 0 ]; do [ "$1" = -o ] && echo compiled > "$2"; shift; done');
		fake(
			'curl',
			'while [ $# -gt 0 ]; do [ "$1" = -o ] && echo downloaded > "$2"; shift; done',
		);
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	function run(args: string[] = [script], env: Record<string, string> = {}) {
		return spawnSync('/bin/bash', args, {
			encoding: 'utf8',
			cwd: root,
			env: { PATH: `${fakes}:/usr/bin:/bin`, HOME: root, TMPDIR: temp, ROOT: root, ...env },
		});
	}
	const log = () => read(join(root, 'log'));
	/** The README form: no script file, so nothing to find siblings beside. */
	const piped = () => ['-c', read(script)];

	it('installs from a clone, twice, without downloading', () => {
		for (let i = 0; i < 2; i++) {
			const result = run();
			expect(result.stderr).toBe('');
			expect(result.status).toBe(0);
			expect(result.stdout).toContain('~/Kindle/My Clippings.txt');
			expect(result.stdout).toContain(`${bin}/kindle-sync`);
		}
		expect(readdirSync(bin).sort()).toEqual(['kindle-sync', 'mtp-pull']);
		expect(read(join(bin, 'kindle-sync'))).toBe(read(join(scripts, 'kindle-sync.sh')));
		for (const name of ['kindle-sync', 'mtp-pull']) {
			expect(statSync(join(bin, name)).mode & 0o777).toBe(0o755);
		}
		expect(log()).not.toContain('curl');
		expect(log().match(/brew install libmtp/g)).toHaveLength(1);
		expect(log()).toContain(`-I${root}/brew/include/libusb-1.0 -L${root}/brew/lib`);
	});

	it('downloads when run from a pasted command, and cleans up', () => {
		// Files that happen to be in the working directory are not a clone.
		cpSync(join(scripts, 'mtp-pull.c'), join(root, 'mtp-pull.c'));
		cpSync(join(scripts, 'kindle-sync.sh'), join(root, 'kindle-sync.sh'));
		const result = run(piped());
		expect(result.stderr).toBe('');
		expect(result.status).toBe(0);
		expect(read(join(bin, 'kindle-sync'))).toBe('downloaded\n');
		const base =
			'https://raw.githubusercontent.com/nickFalcone/kindle-clippings-sync/main/scripts';
		expect(log()).toContain(`${base}/mtp-pull.c`);
		expect(log()).toContain(`${base}/kindle-sync.sh`);
		expect(readdirSync(temp)).toEqual([]);
	});

	it('downloads from KINDLE_SYNC_REF', () => {
		run(piped(), { KINDLE_SYNC_REF: 'feat/x' });
		expect(log()).toContain('/kindle-clippings-sync/feat/x/scripts/mtp-pull.c');
	});

	it('leaves an existing kindle-sync symlink and its target alone', () => {
		const target = join(root, 'developer.sh');
		writeFileSync(target, 'my clone');
		symlinkSync(target, join(bin, 'kindle-sync'));
		const result = run();
		expect(result.status).toBe(0);
		expect(result.stdout).toContain('symlink');
		expect(lstatSync(join(bin, 'kindle-sync')).isSymbolicLink()).toBe(true);
		expect(read(target)).toBe('my clone');
	});

	it.each(['curl', 'cc'])('changes nothing in bin and cleans up when %s fails', (name) => {
		fake(name, 'exit 22');
		expect(run(piped()).status).not.toBe(0);
		expect(readdirSync(bin)).toEqual([]);
		expect(readdirSync(temp)).toEqual([]);
	});

	it('stops when not on macOS', () => {
		fake('uname', 'echo Linux');
		const result = run();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain('macOS');
		expect(log()).not.toContain('brew');
	});

	// On a Mac the script would find the real Homebrew here.
	it.skipIf(process.platform === 'darwin')('links to Homebrew when it is missing', () => {
		rmSync(join(fakes, 'brew'));
		const result = run();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain('https://brew.sh');
	});

	it('asks for the command line tools when they are missing', () => {
		// /usr/bin/cc exists on every Mac, even with no compiler behind it.
		fake('xcode-select', 'exit 2');
		const result = run();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain('xcode-select --install');
		expect(log()).not.toContain('brew install');
	});

	it('runs nothing when the download is cut short', () => {
		const lines = read(script).trimEnd().split('\n');
		run(['-c', lines.slice(0, -1).join('\n')]);
		expect(log()).toBe('');
		expect(existsSync(join(bin, 'mtp-pull'))).toBe(false);
	});
});

const hasPowerShell =
	spawnSync('powershell.exe', ['-NoProfile', '-Command', 'exit 0']).status === 0;

interface WindowsResult {
	error: string;
	preference: string;
	files: Record<string, string>;
	urls: string[];
	output: string;
}

describe
	.skipIf(!hasPowerShell)
	.concurrent('install-windows.ps1', { timeout: 60_000 }, () => {
		const base64 = (name: string) => readFileSync(join(scripts, name)).toString('base64');

		/**
		 * The script text is passed in, so paths need no WSL translation. `clone`
		 * writes it beside the helper files and runs it; otherwise it goes
		 * through Invoke-Expression at the prompt, as in the README.
		 */
		function run({ clone = false, fail = '', ref = '', old = false }): Promise<WindowsResult> {
			const command = `
$ProgressPreference = 'SilentlyContinue'
$root = Join-Path ([IO.Path]::GetTempPath()) ('install-windows-' + [guid]::NewGuid())
$env:USERPROFILE = Join-Path $root 'home'
$env:KINDLE_SYNC_REF = '${ref}'
$dest = Join-Path $env:USERPROFILE 'Kindle'
$clone = Join-Path $root 'clone'
New-Item -ItemType Directory -Path $clone, $env:USERPROFILE | Out-Null
if ($${old}) {
	New-Item -ItemType Directory -Path $dest | Out-Null
	[IO.File]::WriteAllText("$dest\\kindle-sync.ps1", 'old')
	[IO.File]::WriteAllText("$dest\\kindle-sync.cmd", 'old')
}
$global:urls = @()
function Invoke-WebRequest([string]$Uri, [string]$OutFile, [switch]$UseBasicParsing) {
	if (-not $UseBasicParsing) { throw 'needs -UseBasicParsing' }
	$global:urls += $Uri
	if ('${fail}' -and $Uri.EndsWith('${fail}')) { throw 'faked 404' }
	[IO.File]::WriteAllText($OutFile, "downloaded\`nfile\`n")
}
$source = [Text.Encoding]::ASCII.GetString([Convert]::FromBase64String('${base64('install-windows.ps1')}'))
$failure = ''
try {
	if ($${clone}) {
		[IO.File]::WriteAllText("$clone\\install-windows.ps1", $source)
		[IO.File]::WriteAllText("$clone\\kindle-sync.ps1", "clone\`nfile\`n")
		[IO.File]::WriteAllText("$clone\\kindle-sync.cmd", "clone\`nfile\`n")
		Set-ExecutionPolicy -Scope Process Bypass -Force
		$output = & "$clone\\install-windows.ps1" 6>&1 | Out-String
	} else {
		$output = $source | Invoke-Expression 6>&1 | Out-String
	}
} catch { $failure = $_.Exception.Message }
$files = @{}
if (Test-Path $dest) {
	Get-ChildItem -Force $dest | ForEach-Object { $files[$_.Name] = [IO.File]::ReadAllText($_.FullName) }
}
Remove-Item -Recurse -Force $root
'RESULT:' + (@{ error = $failure; preference = "$ErrorActionPreference"; files = $files; urls = $global:urls; output = "$output" } | ConvertTo-Json -Compress)
`;
			const encoded = Buffer.from(command, 'utf16le').toString('base64');
			return new Promise((resolve, reject) => {
				execFile(
					'powershell.exe',
					['-NoProfile', '-EncodedCommand', encoded],
					{ encoding: 'utf8' },
					(_error, stdout, stderr) => {
						const line = stdout.split(/\r?\n/).find((l) => l.startsWith('RESULT:'));
						if (!line) reject(new Error(`no result:\n${stdout}\n${stderr}`));
						else resolve(JSON.parse(line.slice('RESULT:'.length)) as WindowsResult);
					},
				);
			});
		}

		it('copies from a clone without downloading, writing the .cmd with CRLF', async () => {
			const result = await run({ clone: true, old: true });
			expect(result.error).toBe('');
			expect(result.urls).toEqual([]);
			expect(result.files).toEqual({
				'kindle-sync.ps1': 'clone\nfile\n',
				'kindle-sync.cmd': 'clone\r\nfile\r\n',
			});
		});

		it('downloads under Invoke-Expression and leaves the session as it was', async () => {
			const result = await run({});
			expect(result.error).toBe('');
			const base =
				'https://raw.githubusercontent.com/nickFalcone/kindle-clippings-sync/main/scripts';
			expect(result.urls).toEqual([`${base}/kindle-sync.ps1`, `${base}/kindle-sync.cmd`]);
			expect(result.files).toEqual({
				'kindle-sync.ps1': 'downloaded\nfile\n',
				'kindle-sync.cmd': 'downloaded\r\nfile\r\n',
			});
			expect(result.output).toContain('"%USERPROFILE%\\Kindle\\kindle-sync.cmd"');
			expect(result.preference).toBe('Continue');
		});

		it('downloads from KINDLE_SYNC_REF', async () => {
			const { urls } = await run({ ref: 'feat/x' });
			expect(urls[0]).toContain('/kindle-clippings-sync/feat/x/scripts/');
		});

		it('keeps the old files when the second download fails', async () => {
			const result = await run({ old: true, fail: 'kindle-sync.cmd' });
			expect(result.error).toContain('faked 404');
			expect(result.files).toEqual({ 'kindle-sync.ps1': 'old', 'kindle-sync.cmd': 'old' });
		});
	});
