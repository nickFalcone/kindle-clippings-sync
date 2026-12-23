# scripts/ — USB helpers

Modern Kindles (firmware 5.16.2+) use MTP; macOS can't mount them. `mtp-pull.c` (installed at `/opt/homebrew/bin/mtp-pull`) fetches `My Clippings.txt` in a **single MTP session** — Kindles intermittently refuse a second session, and the stock `mtp-getfile` exits 0 on failure, so don't replace it with libmtp's CLI tools. It includes a libusb reset fallback. An optional third argument writes `device-asins.raw.json` (ASINs from book/sidecar folder names in the same listing pass). `kindle-sync.sh` wraps it as the plugin's pre-sync command (pull only; Obsidian runs the sync). Hardware quirk: the Kindle drops off the USB bus entirely a short while after plug-in; nothing can reach it until replugged — this is not a bug in the scripts.

Windows: `kindle-sync.ps1` / `kindle-sync.cmd` do the same pull via drive-letter mass storage if present, otherwise Shell.Application MTP. Install with `scripts/install-windows.sh` (WSL) or `scripts/install-windows.ps1`. Default dest is `%USERPROFILE%\Kindle\My Clippings.txt`. The plugin stores that path and the pre-sync command per OS in `data.json` (`settings.platforms`) so a shared vault does not clobber the Mac helper.

The helper trusts a source only by its USB vendor ID (`1949`), never by name or contents; the MTP path match is anchored because network devices under This PC choose part of their own path.
