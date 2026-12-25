---
name: verify
description: Check that a change to the plugin works, without touching the live vault. Use before committing a change to src/, scripts/ or tests/, or when asked to verify, test or try the plugin.
---

# Verify the plugin

Run these in parallel; all must pass (lint has one accepted warning, see CONTRIBUTING.md):

```bash
npm test
npm run build
npm run lint
```

## See the real output

For any change under `src/` that can affect notes, run the real sync against the in-memory vault and read what it writes:

```bash
node .claude/skills/verify/preview-sync.mjs "<My Clippings.txt>" <new folder in your scratchpad>
```

It fails if a second sync changes any note. The owner's real file is `/mnt/c/Users/nicho/Kindle/My Clippings.txt` on WSL and `~/Kindle/My Clippings.txt` on macOS. The script only reads it. The text is private: never copy it into the repo, a commit or a PR. Without that file, write a small one using the formats in `tests/parser.test.ts`.

To see what your change did, run the script on `main` too (in a `git worktree` with `npm ci`) and `diff -r` the two folders. Explain every difference. For a refactor there should be none.

## Other changes

- **`src/parser.ts` performance:** `npm run bench` before and after.
- **`scripts/` helpers:** `tests/installers.test.ts` and `tests/windowsHelper.test.ts` run the real scripts with faked devices. Real USB behavior needs a Kindle plugged in, so say that it is untested.

`npm run deploy` and `npm run pre-pr` copy the build into the owner's live vault. They belong to opening a PR, not to this check, and they cannot run in a cloud session.
