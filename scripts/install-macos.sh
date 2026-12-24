#!/bin/bash
# Build and install the macOS Kindle helper (mtp-pull and kindle-sync) into
# Homebrew's bin folder. Safe to run again to update it.
#
#   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/nickFalcone/kindle-clippings-sync/main/scripts/install-macos.sh)"
#
# Run from a clone, it uses the files beside it; otherwise it downloads them.
#
# Env:
#   KINDLE_SYNC_REF  branch or tag to download from (default main)

set -euo pipefail

die() { echo "install-macos: $*" >&2; exit 1; }

# $1 is this script's path, empty when it was not run from a file.
main() {
	[ "$(uname -s)" = Darwin ] || die "this installer is for macOS only"

	# A new Homebrew install is not on PATH until its "Next steps" are followed.
	local brew="" candidate
	for candidate in brew /opt/homebrew/bin/brew /usr/local/bin/brew; do
		if command -v "$candidate" >/dev/null; then
			brew="$candidate"
			break
		fi
	done
	[ -n "$brew" ] || die "Homebrew is required. Install it from https://brew.sh, then run this again."

	# /usr/bin/cc exists even without a compiler, and running it would open an
	# install dialog, so ask xcode-select as well.
	if ! command -v cc >/dev/null || ! xcode-select -p >/dev/null 2>&1; then
		die "a C compiler is required. Run 'xcode-select --install', then run this again."
	fi

	if ! "$brew" list libmtp >/dev/null 2>&1; then
		"$brew" install libmtp
	fi
	local prefix
	prefix="$("$brew" --prefix)"
	local bin="$prefix/bin"

	# Global, because the trap outlives this function.
	work="$(mktemp -d)"
	staged="$bin/.kindle-sync-install.$$"
	trap 'rm -rf "$work" "$staged"' EXIT

	local src=""
	[ -z "$1" ] || src="$(cd "$(dirname "$1")" && pwd)"
	if [ -z "$src" ] || [ ! -f "$src/mtp-pull.c" ] || [ ! -f "$src/kindle-sync.sh" ]; then
		src="$work"
		local url="https://raw.githubusercontent.com/nickFalcone/kindle-clippings-sync/${KINDLE_SYNC_REF:-main}/scripts"
		echo "Downloading the helper from $url"
		curl -fsSL -o "$src/mtp-pull.c" "$url/mtp-pull.c"
		curl -fsSL -o "$src/kindle-sync.sh" "$url/kindle-sync.sh"
	fi

	cc -o "$work/mtp-pull" "$src/mtp-pull.c" \
		"-I$prefix/include" "-I$prefix/include/libusb-1.0" "-L$prefix/lib" -lmtp -lusb-1.0

	install_file "$work/mtp-pull" "$bin/mtp-pull"
	if [ -L "$bin/kindle-sync" ]; then
		echo "Left $bin/kindle-sync alone: it is a symlink to $(readlink "$bin/kindle-sync")"
	else
		install_file "$src/kindle-sync.sh" "$bin/kindle-sync"
	fi

	cat <<DONE

Installed the macOS helper to $bin

In Obsidian -> Settings -> Kindle Clippings Sync, click "Use standard helper",
or enter these yourself:

  Path to My Clippings.txt:
    ~/Kindle/My Clippings.txt

  Pre-sync command:
    $bin/kindle-sync

Then plug in the Kindle, sync, and approve the pre-sync command when asked.
DONE
}

# Rename into place: never leaves half a file, and never writes through a symlink.
install_file() {
	cp "$1" "$staged"
	chmod 755 "$staged"
	mv -f "$staged" "$2"
}

# Last line on purpose, so a partial download runs nothing.
main "${BASH_SOURCE[0]:-}"
