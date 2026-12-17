# Sonar

An [Orca](https://github.com/stablyai/orca) plugin that maps your AI coding setup in one place: the accounts Orca manages, every MCP server and skill across Claude Code, Codex, Cursor, Antigravity and Orca itself, which repos allow which servers, live quotas, and 30-day usage. It also fixes what it finds, with guarded writes.

- **Sidebar panel**: health score, quotas, repo isolation, prioritized alerts with one-click fixes, then accounts, MCP servers (with expected Work / Personal / Shared scope), skills grouped by name with duplicates, and plugins.
- **Matrix editor** (`.sonar/matrix.sonar.json`, opened with **Sonar: Open Full Matrix**): MCP × repos, MCP × tools/accounts, skills × tools/accounts, skills × repos, where each cell is a toggle, plus pause, resume, delete and auto-approve per server or skill.
- **Status bar item**: the number of open alerts, colored by the worst one. **Sonar: Refresh Scan** forces a new scan.

The UI is in English or French, following Orca's language (`orca.locale`).

## Install and develop

Requires Orca 1.4.291 or later. There is no build step: Orca transpiles the TypeScript worker and serves the frames as they are.

```sh
git clone https://github.com/Tmauc/sonar && cd sonar
orca plugin dev load .         # or: orca plugin dev watch .  (streams logs and reloads, Ctrl-C unloads)
```

Orca asks you to approve the plugin's permissions on first load. For type-checking and tests, use Node 26 (exact version in `.nvmrc`) and pnpm 12.22.0. npm is refused, and Node 26 no longer ships corepack, so install pnpm with `npm install -g pnpm@12.22.0`.

```sh
pnpm install                   # dev dependencies only: TypeScript and @types/node
orca plugin types .            # writes Orca's typings to .orca/types (git-ignored)
pnpm typecheck
orca plugin test .             # Node tests on temporary HOME fixtures, never your real files
orca plugin validate .
```

With the folder loaded, `orca plugin dev request . sonar.getSnapshot --data '{"force":true}'` runs a scan the way the panel does.

`pnpm-workspace.yaml` holds the install policy: versions must be at least 7 days old, and dependency install scripts are blocked unless listed in `allowBuilds`. For an urgent security fix, add `package@version` under `minimumReleaseAgeExclude` in the PR that bumps it, with a comment giving the date to remove it.

## Permissions

| Permission | Why |
| --- | --- |
| `trusted-worker` execution | The worker reads and edits config files in your home folder (`~/.claude*`, `~/.codex`, `~/.cursor`, repo `.claude/` folders) and runs the `orca` CLI. Plugin sandboxes cannot reach those files. |
| `storage:own` | Caches the last snapshot and keeps your scope overrides, paused MCP servers and skills, and the configs of servers you switched off so they can be restored. |
| `workspace:read` | Lists workspaces and their agent status for the write guard, and finds the focused workspace to open the matrix in. |
| `workspace:write` | Opens the matrix file and `SKILL.md` files in Orca's editor. |
| `agent:read` | Reads agent states for the write guard. |

Sonar makes no network requests and sends nothing anywhere.

## Write safety

Every change goes through the same rules:

1. **Write guard.** Edits to tool configs are refused while any Orca workspace has an agent mid-turn or awaiting a permission, or while a Claude config `.lock` file exists. Changing a server's expected scope and repo allow/block rules are not guarded: the first only touches Sonar's storage, the second only applies to the repo's next session.
2. **Targets come from the last scan.** The worker only writes to tool configs, repos and skill folders that the current snapshot lists; paths sent by the UI are never trusted as such.
3. **Backups.** Before a tool config changes, Sonar copies it next to the original as `<file>.sonar-bak-<timestamp>` and keeps the 10 most recent.
4. **Atomic writes.** New content goes to a temporary file that is renamed over the original. The file mode (for example `0600`) is kept, and symlinked configs are written through to their target.
5. **Unreadable configs are left alone.** If a JSON config does not parse, Sonar reports it and changes nothing, instead of rewriting it.
6. **Deletions go to the Trash** (`~/.Trash` on macOS, `~/.local/share/Trash/files` elsewhere), renamed `sonar-<kind>-<name>-<timestamp>`. Nothing is removed with `rm -rf`. Managed and built-in skills are never touched, and a skill folder that other folders link to is not removed.
7. **One write at a time.** Actions run through a single queue, then a fresh scan updates every open panel and editor.

## Configuration

Sonar works without configuration. To classify repos and accounts as Work or Personal, create `~/.sonar/config.json`:

```json
{
  "scopeRoots": { "work": ["~/Work"], "personal": ["~/Personal"] },
  "accountScopes": { "me@example.com": "personal" },
  "scopeScript": "~/bin/apply-mcp-scope"
}
```

- `scopeRoots`: folders whose Git repositories (up to four levels deep) belong to each scope. This enables the repo isolation report.
- `accountScopes`: account email → `work`, `personal`, `shared` or `unknown`. Without it, an account is Work when Orca reports an organization, Personal when its email uses a well-known consumer domain (gmail.com, outlook.com…), and Unknown otherwise.
- `scopeScript`: an optional executable that writes per-repo MCP deny rules. When set, the "missing local rules" alert offers to run it (`.py` files run with `python3`).

`ORCA_CLI_COMMAND` sets the `orca` CLI to use. Otherwise Sonar looks for `orca` on `PATH`, then falls back to the default macOS install, `/Applications/Orca.app/Contents/Resources/bin/orca`.

## Data Sonar keeps

- In the plugin's storage: the last snapshot, your scope overrides, paused servers and skills, and the full config of each MCP server you switch off or pause, **including its `env` values**, so it can be restored exactly. Delete the plugin's storage to clear it.
- In `~/.sonar/`: `config.json` (yours) and `paused-skills/` (copies of paused skills).
- In a repo: `.sonar/matrix.sonar.json` for the matrix and `.claude/settings.local.json` / `.claude/skills/` when you toggle a server or skill there. Sonar adds them to `.git/info/exclude` so they are never committed.

## Known limits

- macOS first. Paths for Orca's Claude profiles and the Trash follow macOS, with a Linux fallback for the Trash. Restoring from the Trash is a manual move: Finder's "Put Back" does not know these files.
- The panel and editor load shared files from `src/ui/`, so they need Orca's isolated desktop frames. Browser clients that require single-file frames are not supported.
- Usage counts are estimates. They come from the tail of the 120 most recent Claude transcripts of the last 30 days, matched by tool and skill names.
- Codex's `config.toml` is edited with a small line-based parser for `[mcp_servers.<name>]` tables. Servers whose names need quoting can be switched off and restored, but not copied into Codex.
- Antigravity's MCP list and Orca's own MCP store are read-only.
- The status bar tooltip and command results are in English: the worker has no access to Orca's locale.

## Screenshots

Catalog screenshots, the cover and the icon go in `assets/` (none are included yet).

## License

[MIT](LICENSE)
