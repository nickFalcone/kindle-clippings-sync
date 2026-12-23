import { expandUserPath } from './expandPath';

/** The settings that point the plugin at the helper from scripts/install-*. */
export interface StandardHelper {
	clippingsPath: string;
	preSyncCommand: string;
}

/** Per OS, most likely first. The installers print these same values. */
const STANDARD_HELPERS: Partial<Record<string, StandardHelper[]>> = {
	// Homebrew's prefix: /opt/homebrew on Apple Silicon, /usr/local on Intel.
	darwin: ['/opt/homebrew/bin/kindle-sync', '/usr/local/bin/kindle-sync'].map(
		(preSyncCommand) => ({
			clippingsPath: '~/Kindle/My Clippings.txt',
			preSyncCommand,
		}),
	),
	win32: [
		{
			clippingsPath: '%USERPROFILE%\\Kindle\\My Clippings.txt',
			preSyncCommand: '"%USERPROFILE%\\Kindle\\kindle-sync.cmd"',
		},
	],
};

export function hasStandardHelper(platform: string): boolean {
	return STANDARD_HELPERS[platform] !== undefined;
}

/** The settings for the helper installed on this computer, or null if none is. */
export function findStandardHelper(
	platform: string,
	fileExists: (path: string) => boolean,
): StandardHelper | null {
	return (
		STANDARD_HELPERS[platform]?.find(({ preSyncCommand }) =>
			fileExists(expandUserPath(preSyncCommand.replace(/"/g, ''))),
		) ?? null
	);
}
