# Testing conventions

Fixtures are inline strings built with the `entry()` helper in `tests/parser.test.ts`; real-device patterns (draft clusters, trailing-space authors) are reconstructed there — extend those rather than inventing formats.

Two layers cover the sync itself, and they are not redundant:

- `tests/pipeline.test.ts` composes the pure functions against an in-memory Map "vault". Fast, no mocks, but it **reimplements** the loop, so it cannot catch drift in `main.ts`.
- `tests/main.test.ts` drives the real `doSync()`. `vitest.config.ts` aliases the `obsidian` module to `tests/mocks/obsidian.ts`, an in-memory stand-in (vault as a Map, folders as a Set, `notices[]` for assertions, `Plugin.saveData` round-tripped through JSON, `buttons`/`clickButton()`/`openModals` for modal interaction). This is the only place branches that exist solely in `main.ts` are reachable: folder-occupies-the-path, unusable filename, unload mid-sync, `create` vs `process` selection. Extend that mock rather than adding a second one.
- `tests/preSync.test.ts` covers the pre-sync command hook — the consent gate, approval persistence, failure handling, and the `onunload` kill. It owns a `child_process` mock because **`promisify(exec)` only exposes `.child` via a `util.promisify.custom` implementation**: a plain callback-style stub leaves `pending.child` undefined, `onunload()`'s `?.kill()` silently no-ops, and the kill test passes while proving nothing. Keep that symbol. Tests start the sync, click a button or unload, then await — the modal promise only settles from a handler.

- `tests/windowsHelper.test.ts` runs the real `scripts/kindle-sync.ps1` under `powershell.exe` (Windows and WSL; skipped elsewhere), with device lookups faked by `tests/fixtures/kindle-sync-harness.ps1`. The helper trusts a source only by its USB vendor ID (`1949`), never by name or contents, and refuses Fire tablets and phones (by product ID or an `Android` folder), where any app can write the file; the MTP path match is anchored because network devices under This PC choose part of their own path.
- `tests/installers.test.ts` runs the real `scripts/install-macos.sh` (any Unix, with `brew`, `cc`, `curl` and `uname` faked on `PATH`) and `scripts/install-windows.ps1` (where `powershell.exe` exists, with `Invoke-WebRequest` faked) in temp folders.
