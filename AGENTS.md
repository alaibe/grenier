# Grenier

A team's shared memory for people and their AI agents: a pnpm workspace in TypeScript (`apps/cli`, `apps/server`,
`packages/*`) and a Tauri desktop app (`apps/desktop`).

## Checks

- Before you finish, run what CI runs on every push, from the repository root:
  `pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e`, then
  `node scripts/version.ts check`. `pnpm format` fixes the formatting.
- On every tracked file with a sh or bash shebang (`*.sh`, `apps/desktop/bin/grenier` and `grenier-linux`):
  `bash -n`, `shfmt -d -i 4 -ci -bn` and `shellcheck -S warning`.
- `pnpm test:e2e` builds first because it runs `apps/cli/dist`. One file: `pnpm test:e2e tests/e2e/<file>`.
- When `apps/desktop/src-tauri` changes, run these on this Mac, as Linux CI never lints the macOS code.
  1. `pnpm build && pnpm --filter @grenier/desktop build && pnpm --filter @grenier/desktop sidecar`
  2. `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets --locked -- -D warnings`
  3. `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml`
- When the proxy, the MCP tools, the routines' runs or `bench/` change, run `pnpm test:agents` by hand. CI has no
  Claude Code.

## Rules

- Nothing leaves the machine by default but what the desktop app sends until the person turns each off:
  - usage statistics: only what `usage.rs` lists
  - error reports: only what `error_reports.rs` lists, never an error's message
- The team store is opt-in.
- In `apps/desktop`, `src/errors/describe.ts` and `watch.ts`, `src/usage/tracker.ts` and `src-tauri/src/usage-vectors.json`
  are the same files in Kestrel and Statim: change all three.
- The daemon listens on `127.0.0.1` only, and every endpoint but the proxy needs a token.
- Keys and auth headers are forwarded, never stored, logged or shared. The keys a person types for a shared MCP server
  go only into their own agents' configs.
- The team store never holds file contents, prompts or keys, and `me` records leave sealed.
- The domain's rules live in `@grenier/core` and every side calls them: `recordProblem`, `memberMay` and `untrusted`.
- An agent writes only in Me. A routine runs only as its admin and its machine's rules allow.
- `@grenier/core` and `@grenier/store` also run on Cloudflare Workers: Node-only code goes in their `/node` and
  `/sqlite` entries.
- A schema change is a new migration, never an edit to a shipped one: `pnpm db:generate`, or the team store's
  `pnpm --filter @grenier/server db:generate`.
- Tests run the same on every system and never touch the real `~/.grenier` or `~/.claude`.
- Dependencies are exact versions. Prices live only in `packages/log/prices.toml`.
- No backward compatibility: delete what is obsolete, with no shim, fallback or migration of old data.
- A comment is one line that says why, or there is none.
- The user guide is `../laibe/content/grenier/guide`: update it when usage changes.

## Design

- The desktop app follows the laibe design system as of its 2026-12-27 changelog entry (`git.laibe.cc/anthony/design`)
  with the `gold` accent. It still takes ⌘N and ⌘1–9, which the system dropped on 2026-12-01. Before a UI change, read
  its `principles.md` and the component pages it touches.
- `apps/desktop/src/laibe/` is a copy of the system's CSS: replace it when the system changes, never edit it here.
- Components in `src/ui/` are thin wrappers, one per system page. Views pass a variant, never a colour or type.
- The window is the system's app shell, with places and items in the URL's hash.
- Every action is a command in `shell/commands.tsx`, which drives the keys, the ⌘K palette, the `?` overlay and the
  status bar's hints.
- The site's screenshots come from `screenshots/capture.sh site`, weekly in the Screenshots workflow. They are listed in
  `screenshots/site.yaml` and follow the system's `patterns/screenshots.md`.
