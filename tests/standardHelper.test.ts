import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App as ObsidianApp, PluginManifest } from 'obsidian';
import { App, buttons, clickButton, notices, resetObsidianMock } from './mocks/obsidian';

const disk = vi.hoisted(() => ({ files: new Set<string>() }));
vi.mock('fs', () => ({ existsSync: (path: string) => disk.files.has(path) }));

import KindleClippingsSyncPlugin from '../src/main';
import { KindleClippingsSettingTab } from '../src/settings';
import { findStandardHelper, hasStandardHelper } from '../src/standardHelper';

const APPLE_SILICON = '/opt/homebrew/bin/kindle-sync';
const INTEL = '/usr/local/bin/kindle-sync';
const WINDOWS = 'C:\\Users\\me\\Kindle\\kindle-sync.cmd';
const MAC_PATH = '~/Kindle/My Clippings.txt';

beforeEach(() => {
	resetObsidianMock();
	disk.files.clear();
	vi.stubEnv('USERPROFILE', 'C:\\Users\\me');
});
afterEach(() => vi.unstubAllEnvs());

describe('findStandardHelper', () => {
	const find = (platform: string, ...files: string[]) =>
		findStandardHelper(platform, (path) => files.includes(path));

	it.each([
		['Apple Silicon', [APPLE_SILICON], APPLE_SILICON],
		['Intel', [INTEL], INTEL],
		['both Homebrew prefixes', [INTEL, APPLE_SILICON], APPLE_SILICON],
	])('macOS, %s', (_label, files, preSyncCommand) => {
		expect(find('darwin', ...files)).toEqual({ clippingsPath: MAC_PATH, preSyncCommand });
	});

	it('Windows: checks the expanded, unquoted path but returns the portable command', () => {
		expect(find('win32', WINDOWS)).toEqual({
			clippingsPath: '%USERPROFILE%\\Kindle\\My Clippings.txt',
			preSyncCommand: '"%USERPROFILE%\\Kindle\\kindle-sync.cmd"',
		});
	});

	it.each(['darwin', 'win32'])('returns null when the helper is missing: %s', (platform) => {
		expect(find(platform)).toBeNull();
	});

	it('has no helper for Linux', () => {
		expect(hasStandardHelper('linux')).toBe(false);
		expect(findStandardHelper('linux', () => true)).toBeNull();
	});
});

describe('"Use standard helper" button', () => {
	const LABEL = 'Use standard helper';

	async function openTab(platform = 'darwin', settings = {}) {
		const app = new App() as unknown as ObsidianApp;
		const plugin = new KindleClippingsSyncPlugin(app, {} as PluginManifest);
		plugin.hostPlatform = platform;
		await plugin.loadPersisted();
		Object.assign(plugin.settings, settings);
		const tab = new KindleClippingsSettingTab(app, plugin);
		tab.display();
		return { plugin, display: vi.spyOn(tab, 'display') };
	}

	it('fills and saves both fields, redraws, and does not approve the command', async () => {
		disk.files.add(APPLE_SILICON);
		const { plugin, display } = await openTab();
		clickButton(LABEL);
		await vi.waitFor(() => expect(display).toHaveBeenCalledOnce());
		await plugin.loadPersisted();
		expect(plugin.settings).toMatchObject({
			clippingsPath: MAC_PATH,
			preSyncCommand: APPLE_SILICON,
			approvedPreSyncCommand: '',
		});
	});

	it.each([
		['clippingsPath', '/my/file.txt', 'Path to My Clippings.txt'],
		['preSyncCommand', '/my/script', 'Pre-sync command'],
	])('keeps an existing %s and says so', async (key, value, label) => {
		disk.files.add(APPLE_SILICON);
		const { plugin, display } = await openTab('darwin', { [key]: value });
		clickButton(LABEL);
		await vi.waitFor(() => expect(display).toHaveBeenCalledOnce());
		expect(plugin.settings).toMatchObject({
			clippingsPath: MAC_PATH,
			preSyncCommand: APPLE_SILICON,
			[key]: value,
		});
		expect(notices).toHaveLength(1);
		expect(notices[0]).toContain(`Left unchanged: ${label}.`);
	});

	it('changes nothing and points to the README when the helper is missing', async () => {
		const { plugin, display } = await openTab();
		const before = { ...plugin.settings };
		clickButton(LABEL);
		await vi.waitFor(() => expect(notices).toHaveLength(1));
		expect(notices[0]).toContain('README');
		expect(plugin.settings).toEqual(before);
		expect(display).not.toHaveBeenCalled();
	});

	it('is hidden on Linux', async () => {
		await openTab('linux');
		expect(buttons.map((b) => b.text)).not.toContain(LABEL);
	});
});
