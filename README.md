# Kindle Clippings Sync

An [Obsidian](https://obsidian.md/) plugin that imports highlights, notes, and bookmarks from a physical Kindle device's `My Clippings.txt` into per-book Markdown notes. One-way, additive, and idempotent: Kindle is the source of truth for new content flowing in; Obsidian is the source of truth for everything once it lands there.

A free, local alternative to paid highlight-sync services for the "physical Kindle over USB" use case. The plugin makes **no network requests** and has **zero runtime dependencies** — everything happens between the file you point it at and your vault.

**Status:** field-verified end-to-end (2026-07-10) on a Kindle Paperwhite Signature Edition under macOS — full 13-book import, no-op re-sync, delta append of new highlights, and a full delete-and-reimport with draft collapse whose per-book output matched the final highlight state shown on the device. The same device on Windows (2026-08-16) pulled via `kindle-sync.cmd` and delta-appended new highlights without rewriting existing notes.

## What it does

- Reads `My Clippings.txt` from a USB-connected Kindle — or any local copy of it (path set in settings, with a native Browse dialog). On modern MTP-only Kindles the file is pulled to a local path first; see the macOS and Windows MTP sections below.
- Parses all highlights, notes, and bookmarks; groups them by book.
- Writes one Markdown note per book (default folder: `Reference/Books`) with YAML frontmatter:

  ```markdown
  ---
  title: "Fahrenheit 451"
  author:
    - "Ray Bradbury"
  source: kindle
  tags: [books]
  ---

  ## Highlights

  - It was a pleasure to burn. (Page 45, Location 810-812)

  ## Notes

  - remember this for the essay (Page 45, Location 812)
  ```

- Re-syncs are **append-only**: the plugin tracks what it has already written (hash set in its own `data.json`), and only appends genuinely new clippings under the right heading. It never rewrites, deletes, or reconciles existing note content — your manual edits, deletions, and commentary are always preserved.
- Clipping text can't load or run anything in your vault: `<`, images and embeds (`![`), backticks, `~~~` fences, `%%` comments and backslashes are escaped, so they display as typed. Links, `#tags` and emphasis still work. This also applies to your own Kindle notes. Dataview inline fields (`key:: value`) are not neutralised.

Trigger a sync via the command palette ("Sync Kindle highlights"), the ribbon book icon, or the "Sync now" button in settings.

## Where this differs from other Kindle importers

Four differences, each a consequence of the design goals above rather than a feature gap:

- **It can read a Kindle that the OS won't mount as a drive.** The usual approaches either look for `My Clippings.txt` on a mounted volume or ask you to pick the file yourself. On firmware 5.16.2+ the device is MTP-only: it never mounts on macOS, and on Windows it appears under This PC rather than as a drive letter. The pre-sync command hook exists to fetch the file off the device first.
- **It reads the device's own file rather than a per-book export.** The other common input is the HTML notebook you export and email yourself from the Kindle app, one book at a time. `My Clippings.txt` carries every book on the device in a single file, including sideloaded titles and personal documents.
- **It writes nothing into your notes to keep track of state.** There are no sentinel comments and no marker-delimited region that the plugin owns and rewrites. What has already been synced is a hash set in the plugin's own `data.json`, so it never parses a note back to learn what it did, and never has to judge whether rewriting part of your file is safe.
- **It collapses on-device edit drafts.** Resizing a highlight or editing a note appends a new entry with an overlapping location range instead of updating the original, so a highlight you adjusted three times is in the file three times. Identity based on location or timestamp treats each of those as a separate highlight; this parser merges those drafts into the final on-device state (see "Duplicates & edit drafts" below).

## Daily use (after setup)

1. Plug the Kindle in with a USB cable. If the Kindle shows a "connect to computer" prompt, tap to accept it.
2. **Right away**, click the book icon in Obsidian's left sidebar (Kindles quietly disconnect themselves a minute or so after being plugged in — if you waited too long, unplug, replug, and click again).
3. A notification tells you what happened: "added N clippings across M books", or "nothing new". If a book's note can't be written, it says which, syncs the other books, and retries that one next time. If some entries are in a language or format the plugin can't read, it says how many (see [Unrecognized entries](#unrecognized-entries)). That's it — new highlights are appended to each book's note; everything you've edited or deleted in those notes is left alone.

## Setup

Desktop only — the plugin reads a file outside your vault. Obsidian must be the macOS or Windows desktop app (not mobile, and not a Linux/WSL copy of Obsidian even if you build the plugin from WSL).

The clippings path and pre-sync command are stored **per OS** (`darwin` / `win32` / `linux`), not per machine. A Mac and a Windows PC sharing one vault — iCloud, Obsidian Sync, or any other folder sync — keep separate helper paths, while sync state and note-format toggles stay shared. Two computers on the **same** OS share those path settings, so prefer `~/Kindle/...` or `%USERPROFILE%\Kindle\...` over a hardcoded username.

The helper writes `My Clippings.txt` to a local folder **outside the vault** (`~/Kindle` or `%USERPROFILE%\Kindle`). That copy is not synced; each computer pulls its own. The plugin's `data.json` *is* in the vault and does sync — that is how the other machine knows what was already imported. Don't copy `data.json` by hand and don't delete it unless you also delete the generated notes.

### Step 1 — install the plugin into Obsidian

Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/nickFalcone/kindle-clippings-sync/releases), and put them in a folder called `kindle-clippings-sync` inside your vault's `.obsidian/plugins/` folder. (The `.obsidian` folder is hidden; in Finder, press `Cmd+Shift+.` inside your vault folder to show it.)

Then restart Obsidian and enable **Kindle Clippings Sync** under Settings → Community plugins → Installed plugins.

<details>
<summary>Or build from source (requires Node ≥ 22)</summary>

```bash
git clone https://github.com/nickFalcone/kindle-clippings-sync.git
cd kindle-clippings-sync
npm install && npm run build
mkdir -p "/path/to/your/vault/.obsidian/plugins/kindle-clippings-sync"
cp main.js manifest.json styles.css "/path/to/your/vault/.obsidian/plugins/kindle-clippings-sync/"
```

</details>

### Step 2 (macOS, modern Kindle) — one-time USB helper setup

Kindles on recent firmware don't show up in Finder at all (see "MTP Kindles on macOS" below for why). This one-time setup installs a small helper that fetches the highlights file over USB. It needs [Homebrew](https://brew.sh), the standard Mac package manager; install that first if you don't have it.

Open the **Terminal** app and paste this ([read the script first](scripts/install-macos.sh) if you like):

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/nickFalcone/kindle-clippings-sync/main/scripts/install-macos.sh)"
```

It installs `libmtp` with Homebrew, then builds `mtp-pull` and puts it and `kindle-sync` in Homebrew's `bin` folder. Run it again at any time to update the helper.

<details>
<summary>Or install it by hand</summary>

Install [Homebrew](https://brew.sh), then:

```bash
brew install libmtp
git clone https://github.com/nickFalcone/kindle-clippings-sync.git ~/kindle-clippings-sync
cc -o "$(brew --prefix)/bin/mtp-pull" ~/kindle-clippings-sync/scripts/mtp-pull.c \
  -I"$(brew --prefix)/include" -I"$(brew --prefix)/include/libusb-1.0" -L"$(brew --prefix)/lib" -lmtp -lusb-1.0
ln -sf ~/kindle-clippings-sync/scripts/kindle-sync.sh "$(brew --prefix)/bin/kindle-sync"
```

(If you already cloned the repo in Step 1, reuse that folder instead of cloning again.)

</details>

### Step 2 (Windows) — one-time USB helper setup

Windows can see an MTP Kindle under This PC, but the file is not on a drive letter, so the plugin cannot browse to it directly. A small helper copies `My Clippings.txt` to `%USERPROFILE%\Kindle\` before each sync. WSL is not required to *use* the plugin; it is only an optional way to copy the helper if you develop from WSL (see [LOCAL-DEV.md](LOCAL-DEV.md)).

Open **PowerShell** and paste this ([read the script first](scripts/install-windows.ps1) if you like):

```powershell
irm https://raw.githubusercontent.com/nickFalcone/kindle-clippings-sync/main/scripts/install-windows.ps1 | iex
```

It puts `kindle-sync.ps1` and `kindle-sync.cmd` in `%USERPROFILE%\Kindle`. Run it again at any time to update the helper.

<details>
<summary>Or install it by hand</summary>

Clone or download this repository, then from PowerShell in its folder:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1
```

</details>

### Step 3 — point the plugin at your highlights

In Obsidian → Settings → Kindle Clippings Sync, click **Use standard helper**. It fills in the path and pre-sync command for the helper you just installed, leaving any field that already has a value, and you still approve the command on the first sync. Then choose your book notes folder.

To enter them yourself, use the column for the machine you are on; path and pre-sync command are per OS. The first time you open settings on a new OS they will look empty even if the other machine is already configured — that is expected.

| Setting | macOS | Windows |
| --- | --- | --- |
| Path to `My Clippings.txt` | `~/Kindle/My Clippings.txt` | `%USERPROFILE%\Kindle\My Clippings.txt` |
| Pre-sync command | `/opt/homebrew/bin/kindle-sync` (Intel: `/usr/local/bin/kindle-sync`) | `"%USERPROFILE%\Kindle\kindle-sync.cmd"` |
| Book notes folder | Wherever you want the book notes, e.g. `Reference/Books` (shared) | same |

Older Kindles that appear as a drive letter: browse to `documents/My Clippings.txt` on the device and leave pre-sync empty. Linux: copy `My Clippings.txt` to a local path yourself and leave pre-sync empty; no helper is shipped yet.

Now plug in your Kindle and click the book icon — see "Daily use" above.

## Settings

| Setting | Default | Notes |
| --- | --- | --- |
| USB helper | — | "Use standard helper" button: fills the clippings path and pre-sync command if they are empty and the helper from Step 2 is installed. Not shown on Linux. |
| Path to `My Clippings.txt` | — | Text field + Browse button. **Per OS** — a Mac path is not used on Windows and vice versa. |
| Book notes folder | `Reference/Books` | Created if missing. Shared across machines. |
| Highlight style | Bullet | `Bullet`, `Quote` or `Callout` — see below. Applies only to highlights synced from now on; existing content is never reformatted. Shared. |
| Include notes | on | Your own Kindle annotations. Shared. |
| Include bookmarks | off | Bookmarks have no text. Shared. |
| Include clipping-limit stubs | on | See "Clipping limit" below. Shared. |
| Book ASINs file | empty | Optional manual JSON overrides (`bookKey` → ASIN). When unset, the plugin reads `device-asins.raw.json` beside the clippings file (written by `kindle-sync`). Per OS. |
| Pre-sync command | empty | Optional shell command run before each sync (e.g. `kindle-sync` to pull the file off an MTP Kindle); sync aborts if it fails. Gated by a confirmation prompt — see below. **Per OS.** |

### Highlight style

**Bullet** (default)

```markdown
- It was a pleasure to burn. (Page 45, Location 810-812)
```

**Quote**

```markdown
> It was a pleasure to burn.
>
> — Page 45, Location 810-812
```

**Callout**

```markdown
> [!quote] Page 45, Location 810-812
> It was a pleasure to burn.
```

The style applies only to highlights with text; notes, bookmarks and clipping-limit stubs stay bullets. Changing it re-imports nothing.

Headings and the other formatting are not settings. They live in one place in code: `TEMPLATE` in `src/bookNoteWriter.ts`.

### Security & privacy disclosures

- **No network requests.** The plugin and the optional macOS/Windows sync helpers (`kindle-sync`, `mtp-pull`) never talk to any server; the plugin has no runtime dependencies and no telemetry. The Step 2 installers are separate: you run them yourself in a terminal, and they download the helper's source files from this repository on GitHub (the macOS one also runs `brew install libmtp`).
- **Cover art URLs.** When an ASIN is known (from `device-asins.raw.json` beside the clippings file, or from the optional Book ASINs file), newly created notes include an absolute `m.media-amazon.com` image URL. The plugin writes the URL only — it does not fetch the image. Obsidian loads the image when you view the note. Existing notes are never updated; sideloaded books without a device ASIN are omitted silently.
- **Reads files outside your vault:** the `My Clippings.txt` path you configure, and optionally `device-asins.raw.json` in the same folder (or a manual Book ASINs file). This is why the plugin is desktop-only.
- **The Browse button uses Electron's native file dialog** (probed defensively; if unavailable, you type the path instead).
- **The plugin never installs, downloads, or updates anything.** `install-macos.sh` and `install-windows.ps1` in Step 2 are one-time installs you run yourself, outside Obsidian. The "Use standard helper" button only checks whether the helper file exists and fills in settings; the plugin only ever runs the pre-sync command you configure, and only when you trigger a sync.
- **The optional pre-sync command executes a shell command that you entered or filled in with that button**, gated as described below.

### Security: why a shell-command setting exists, and how it's gated

MTP-only Kindles can't be read from inside Obsidian — fetching `My Clippings.txt` requires a helper that runs outside the app (see the macOS and Windows MTP sections below). The pre-sync command is the hook for that helper. Since it is by nature an arbitrary shell command, it is scoped and gated:

- It only runs when **you** trigger a sync — never in the background — and the sync aborts if it fails.
- Before a command string runs for the first time, the plugin displays it and asks for confirmation. Approval applies to that **exact string**; if the setting changes in any way, you're asked again before the next sync.
- It runs with your user account's privileges, like Obsidian itself. The setting (and its approval record) live in the plugin's `data.json`, so anything that can write inside your vault's `.obsidian` folder could alter them — the same trust boundary as installing or modifying a plugin. Don't paste commands you don't understand.

## Sync semantics

- **Edit a generated note, then re-sync:** edits untouched. New-ness is decided by the plugin's own synced-hash record, never by re-reading the note.
- **Delete a highlight bullet, then re-sync:** stays deleted permanently.
- **Add a highlight on the Kindle, then re-sync:** only the delta is appended.
- **Delete a highlight on the Kindle:** no-op; the plugin never deletes previously written content.

Sync state lives in the plugin's `data.json` (`syncState.syncedHashes`, keyed by book, values are clipping hashes). Deleting that file makes the next sync treat everything as new — which would re-append all clippings to existing notes. Don't do that unless you also delete the generated notes.

## `My Clippings.txt` format assumptions

The parser (`src/parser.ts`, pure function, fully unit-tested) bakes in these observations about the file format:

- Entries are separated by `==========`. Entry = book line, metadata line, blank line, optional body.
- Three entry types: highlight, note and bookmark (bookmarks have no body). In English: `Your Highlight`, `Your Note`, `Your Bookmark`.
- **Languages:** the metadata line is written in the Kindle's language. English, Spanish, German, French, Portuguese, Japanese, Simplified Chinese and Traditional Chinese are recognized, entry by entry, so a file with several languages works and there is nothing to set. Only English has been checked on a real device; the other wordings come from other open-source projects. Note headings stay in English. See [Unrecognized entries](#unrecognized-entries).
- **Book identity is the exact first line** (e.g. `Fahrenheit 451 (Ray Bradbury)`), sanitized for the filename (names over 200 bytes are shortened and given a short hash). No fuzzy title matching — the exact string is the v1 grouping contract.
- The last parenthetical on the book line is the author string; it's normalized to a list by splitting on `;`, `&`, and `and`, flipping a single `Last, First` comma.
- Page (`on page 92`) is optional; many ebooks only have `at location 1406-1407`. Location may be a range or a single number and is stored as written.
- Two English date formats are recognized: `26 March 2016 14:59:39` (international) and `December 30, 2015 7:31:41 PM` (US), plus one format for each other language. Anything else fails soft — `addedAt` is null. The parser never throws on malformed entries; it skips them.
- Multi-line (paragraph) highlight bodies are preserved and rendered as one indented bullet, or one blockquote in the quote and callout styles.
- A leading UTF-8 BOM and CRLF line endings are both handled (both vary across Kindle firmware).
- **Clipping limit:** for DRM-limited books Kindle writes `<You have reached the clipping limit for this item>` instead of the text. These are surfaced as a visible `**[Clipping limit reached — …]**` stub bullet (toggleable), never silently dropped. The message is recognized only in English; in other languages it is imported as ordinary text.
- **Duplicates & edit drafts:** the file is append-only on-device — exact duplicates are deduped by hash of `(book key, location, type, text)`. Beyond that (confirmed on a real Paperwhite): *resizing a highlight's boundaries or editing a note appends a new entry per adjustment*, with overlapping location ranges — the file journals every intermediate draft, while the device shows only the final state. The parser drops a highlight when a newer one in the same book has an overlapping (or touching) location range **and** related text: the newer contains the older, the older contains a newer one of at least 10 characters, or the end of one matches the start of the other for at least 10 characters. A highlight trimmed to under 10 characters therefore leaves its longer draft behind. Overlap alone is not enough, because locations are coarse and separate highlights often share a boundary. Notes, bookmarks and clipping-limit stubs collapse by overlapping location alone, and a stub never displaces a highlight that has text. "Newer" goes by timestamp, falling back to file order. The trade-off: a draft whose text no longer matches is kept, giving you an extra bullet rather than a lost highlight. Highlights that an earlier version wrongly dropped are appended on your next sync. That first sync after upgrading may also append some old drafts that earlier versions had hidden; delete any you don't want.

### Unrecognized entries

If the sync notice says that entries were not recognized, your Kindle uses a language or format the plugin can't read yet. Those entries are skipped, and the rest are imported as usual.

To get it supported, or if a language listed above imports with a missing or wrong page, location or date, [open an issue](https://github.com/nickFalcone/kindle-clippings-sync/issues) with your Kindle's language and one highlight, one note and one bookmark from `My Clippings.txt`. **Replace the title and the text with made-up words**, and leave the line starting with `-` exactly as it is:

```text
Some Book (Some Author)
- Ihre Markierung auf Seite 7 | Position 93-95 | Hinzugefügt am Samstag, 4. Februar 2017 19:32:01

made-up text
==========
```

Known gap: some Japanese files reportedly mix languages in one line (`- Your Highlight on ページ 13 | 位置No. 360-361 | …`). Those import as English entries without a location. Reading the location now would import them a second time.

## MTP Kindles on macOS (firmware 5.16.2+)

Newer Kindle firmware replaced USB Mass Storage with MTP, which macOS cannot mount — the device never appears in Finder. Two helpers in `scripts/` bridge this:

- `mtp-pull.c` — small C tool (libusb + libmtp) that looks up and fetches one file by name in a **single MTP session**, with a USB device reset fallback. The stock libmtp CLIs need two sessions (list, then fetch), which Kindles intermittently refuse — and `mtp-getfile` exits 0 even on failure. Build: see the comment in the file.
- `kindle-sync.sh` — quits OpenMTP if running, pulls `My Clippings.txt` to a local path (atomic write, never clobbers the previous copy on failure), and writes `device-asins.raw.json` beside it (ASINs scraped from book/sidecar folder names in the same MTP session). Set it as the plugin's **Pre-sync command** (full path, e.g. `/opt/homebrew/bin/kindle-sync`); Obsidian runs the sync after the pull. Env override: `KINDLE_CLIPPINGS_DEST` for where the file lands (default `~/Kindle/My Clippings.txt`); `KINDLE_DEVICE_ASINS_DEST` for the sidecar list (default `device-asins.raw.json` in the same folder). To update the helper, run `scripts/install-macos.sh` again; it leaves a symlinked `kindle-sync` alone.

**Hardware quirk (observed on a Paperwhite Signature Edition):** the Kindle drops off the USB bus entirely a short while after being plugged in — after that, nothing can reach it until you replug. Run the sync soon after connecting the device. If you get "no MTP device found", replug and retry.

## MTP Kindles on Windows (firmware 5.16.2+)

Windows shows the Kindle under This PC as a portable device, not as a drive letter, so the plugin still cannot open `My Clippings.txt` in place. `scripts/kindle-sync.ps1` (installed as `%USERPROFILE%\Kindle\kindle-sync.cmd`) copies the file locally first: it tries a drive letter if the Kindle still mounts that way, then falls back to the Shell.Application MTP copy. It also writes `device-asins.raw.json` beside the clippings file. Env overrides are the same as the macOS helper (`KINDLE_CLIPPINGS_DEST`, `KINDLE_DEVICE_ASINS_DEST`).

The helper reads only from devices whose USB vendor ID is Amazon's (`1949`). USB sticks, phones, folders and network locations are ignored even if they are named "Kindle" or hold a `My Clippings.txt`; an ignored drive that holds the file is named on stderr. Fire tablets and phones have the same vendor ID, but any app on them can write that file, so they are ignored too: the helper recognizes them by USB product ID, or by an `Android` folder at the top of their storage. Over MTP, only a `My Clippings.txt` in the `documents` folder at the top of the storage counts. If two Kindles are connected over MTP, the first one listed that holds the file is used. Limitation: hardware that deliberately fakes Amazon's vendor ID is still accepted.

One-time install: `scripts/install-windows.ps1` (run it again to update the helper). Set the plugin's pre-sync command to `"%USERPROFILE%\Kindle\kindle-sync.cmd"`. (From WSL, `scripts/install-windows.sh` copies the same files into your Windows home directory; Obsidian still has to be the Windows app.)

The same USB drop-off quirk applies; plug in and sync promptly. Field-verified (2026-08-16) on the same Paperwhite Signature Edition: pull + delta append, existing notes left intact.

## Known limitations / untested edge cases

- **Editing a highlight/note on-device *after* it has already been synced:** the append-on-edit behavior predicted in the original spec was **confirmed on real hardware** (highlight-resize drafts observed in a real clippings file) and is handled by the parser's draft collapse — but only for drafts that exist *before* a sync. If you sync, then edit that highlight on the Kindle, the next sync appends the new version as a second bullet: the old bullet is never rewritten or removed, because output is strictly append-only and replacing prior lines risks clobbering adjacent manual edits. Delete the stale bullet by hand if it bothers you (it stays deleted). See the comment on `hashClipping` in `src/parser.ts`.
- No deep links back to the Kindle: `My Clippings.txt` contains no ASIN, which such links require. (Amazon's cloud notebook would expose ASIN — that's the deferred phase-2 wireless path, along with its credential-storage and scraping-fragility tradeoffs.)
- Wireless/cloud sync is explicitly out of scope for v1; the parser is deliberately decoupled from file acquisition so an `AmazonCloudSource` could feed it later without a rewrite.
- Path settings are per OS, not per hostname: a second Mac would reuse the first Mac's clippings path and pre-sync command. Home-relative paths (`~/Kindle`, `%USERPROFILE%\Kindle`) keep that working when usernames differ.

## Development

```bash
npm install
npm test        # Vitest — parser, writer, sync-state, and pipeline tests
npm run build   # type-check + esbuild bundle → main.js
npm run lint
```

`src/parser.ts`, `src/bookNoteWriter.ts`, and `src/syncState.ts` are pure (no Obsidian API) and covered by tests in `tests/`, including end-to-end pipeline tests for the idempotency and edit-preservation guarantees. `src/main.ts` and `src/settings.ts` are the thin Obsidian-facing layer.

Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Clippings-format samples from other Kindle models and Linux test reports are especially useful. Maintainer vault paths, WSL deploy, and the live iCloud `kb` install live in [LOCAL-DEV.md](LOCAL-DEV.md), not here.

## License and credits

MIT — see [LICENSE](LICENSE).

- Dedupe hashing uses [cyrb53](https://github.com/bryc/code/blob/master/jshash/experimental/cyrb53.js) by bryc.
- The optional `mtp-pull` helper links [libmtp](https://libmtp.sourceforge.net/) and [libusb](https://libusb.info/), both LGPL-2.1. You build it locally; it is never distributed with the plugin.
