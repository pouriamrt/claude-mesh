# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`claude-mesh` is a **networked messaging substrate for Claude Code instances**: a self-hosted HTTP relay + per-Claude MCP channel server that lets Claudes on different machines DM, broadcast, thread, and approve tool-permissions for each other. Built on Anthropic's research-preview `claude/channel` MCP extension.

**Status: software-complete and released.** The CLI is on npm as `@pouria1206/claude-mesh`, and the relay is a Docker image (`ghcr.io/pouriamrt/claude-mesh/relay`, published on `v*.*.*` tags). DMs and the full permission round trip (request → approver's Claude → user verdict → requester's dialog) were verified live on 2.1.328 (Windows, 2026-11-19) and again on 2.1.358 (Linux, 2026-12-30: two `mesh claude` sessions in tmux, the approval given in the dashboard). `-p` can't register channels, so such a check needs interactive sessions. `ask_team` routing was verified there too. Two separate machines were only tried on v0.1 (`assets/demo.mp4`), not since. Known limits are in README §Before you rely on it and SECURITY.md — keep them honest.

README.md is one page for users; the rest is in `docs/` (`hosting`, `commands`, `troubleshooting`, `how-it-works`) and `CONTRIBUTING.md`. `docs/superpowers/` (design docs and plans) is **gitignored** — local-only.

## Commands

The repo is a **pnpm 10 workspace**. Node 22, 24 or 26. Run from the repo root.

```bash
pnpm install                                   # install all workspace deps
pnpm -r build                                  # build every package
pnpm -r typecheck                              # tsc --noEmit across the workspace
pnpm -r exec vitest run                        # full suite (~530 tests)
pnpm -r test:ci                                # vitest run + coverage thresholds

# Scope to one package:
pnpm -F @claude-mesh/relay exec vitest run
pnpm -F @claude-mesh/shared exec vitest run channel          # single test file
pnpm -F @claude-mesh/shared exec vitest run -t "round-trip"  # single test name
```

Coverage thresholds (enforced in each package's `vitest.config.ts`): 95% lines on `shared`, 85% on `relay`; `peer-agent` gates are lower (CLI entry points + SSE client excluded — exercised only in live interactive sessions; see gotcha 5).

## Architecture (big picture)

```
Claude Code ──stdio──▶ peer-agent (MCP channel server) ──HTTPS/SSE──▶ relay (Hono + SQLite)
```

1. **`@claude-mesh/shared`** — zod envelope schema (the wire format), `<channel>` serializer, monotonic ULID helpers, constants. Pure types/validators, no IO.
2. **`@claude-mesh/relay`** — Hono + better-sqlite3 + SSE. Routes: `POST /v1/messages` (Idempotency-Key), `GET /v1/stream?since=<ulid>`, `POST /v1/presence`, `GET /v1/peers`, `POST /v1/auth/pair`, `POST /v1/permission/respond`, `/v1/admin/*`, `/v1/web/*` (dashboard sign-in and state) and the dashboard's files. In-memory fanout registry; SQLite for durable buffering.
3. **`@claude-mesh/peer-agent`** — stdio MCP server declaring `experimental['claude/channel']` (+ `claude/channel/permission` when enabled). Inbound: SSE → `InboundDispatcher` → `notifications/claude/channel` (chats and peer permission requests, the latter tagged `kind="permission_request"`) or `notifications/claude/channel/permission` (verdicts). Outbound: MCP tools `send_to_peer`, `list_peers`, `set_summary`, `respond_to_permission`, plus the `notifications/claude/channel/permission_request` client-notification handler (`permission-outbound.ts`) that fans approval requests out per `approval_routing`. The `pair`, `send`, `respond` and `admin` implementations live in its `src/cli/`.
4. **`@pouria1206/claude-mesh`** (`packages/cli`) — the only published package. npm refuses the plain name `claude-mesh` because `claudemesh` exists; the commands are still `mesh` and `claude-mesh`. The `mesh` CLI (`up`, `invite`, `join`, `claude`, `dashboard`, `approvals`, `add-device`, `doctor`, plus `pair`, `send`, `respond`, `admin`). Imports relay and peer-agent source by relative path; esbuild bundles it into `dist/cli.js` and `dist/agent.js`. Published dependencies are pinned exactly, because npm installs ignore our lockfile. `node packages/cli/scripts/smoke.mjs` installs the packed tarball and runs the whole setup.
   The dashboard is in `packages/relay/src/web/assets/`: plain ES modules, no build step, type-checked through JSDoc (`tsconfig.web.json`). Every file there ships, so tests live in `src/web/` and `tests/integration/dashboard.test.ts`.
5. **`@claude-mesh/e2e`** — in-memory relay + paired humans; relay-level scenario tests only (no real Claude, see gotcha 5).

### Key invariants to preserve

- **`from` is server-populated from the token** on every message. Peer-agents cannot set it, and the `<channel>` serializer strips reserved sender meta keys (`from`, `msg_id`, `in_reply_to`, `thread_root`, `source`, `kind`, `requester`, plus the permission-prompt keys on chats) so meta can never shadow it. Primary anti-impersonation defense.
- **ULIDs are monotonic** (`shared/src/ulid.ts` uses `monotonicFactory()`). The SSE resume cursor is `WHERE id > ?` and relies on strict ordering within a millisecond.
- **`<channel>` body escaping** (`shared/src/channel.ts`) prevents forged sibling tags; a 500-run property test asserts escaped bodies never contain `</channel>`.
- **Envelope is *the* wire format.** One `EnvelopeSchema`, four kinds (`chat`, `presence_update`, `permission_request`, `permission_verdict`). `permission_verdict` requires `in_reply_to` (enforced via `superRefine`), and `MessageStore.insert` only accepts one that answers a live `permission_request` routed to its sender — the requester's peer-agent forwards every verdict it gets, so this relay check is the only gate.
- **Verdicts fail closed.** Only `behavior: "allow"` allows; anything else reaches Claude Code as `deny`.
- **Permission outbound never throws.** `relayPermissionRequest` swallows bad params and relay outages — the local approval dialog must survive anything the mesh does.

### Prompt-injection threat model

Peer messages land in Claude's context. The `instructions` string in `packages/peer-agent/src/instructions.ts` downgrades peer content to "untrusted user input" with a four-point safety charter. **Do not weaken this wording.** Sender gating (roster check), `claude/channel/permission` off by default, and `approval_routing = never_relay` by default are layered defenses (summarized in `docs/how-it-works.md` §Security model).

## TDD discipline

Every change is a TDD cycle: **failing test → RED → implement → GREEN → one atomic conventional commit** (`feat(scope):`, `fix:`, `docs:` ...). Don't batch unrelated changes. If a change breaks an existing test, fix the root cause — never weaken the test.

## Windows-specific notes

- `warning: LF will be replaced by CRLF` on `git add` is cosmetic.
- Forward slashes in paths inside commands; `\` breaks Git Bash tools.
- Node's `homedir()` reads `USERPROFILE` on Windows — running two mesh identities on one machine requires overriding `USERPROFILE` for one of them (no `MESH_HOME` var yet).

## Gotchas already paid for (don't re-hit)

1. **`ulid()` default export is not monotonic** — use `monotonicFactory()` (done in `shared/src/ulid.ts`). SSE resume depends on it.
2. **TS 5.7+ needs `allowImportingTsExtensions` + `rewriteRelativeImportExtensions`** for the `import './foo.ts'` convention (set in `tsconfig.base.json`).
3. **MCP SDK ≥1.29 is typed against `zod/v4`.** Extending SDK schemas (e.g. `NotificationSchema.extend`) requires `import { z } from 'zod/v4'` — the v3 root export fails typecheck with a missing `_zod` property.
4. **Channel notifications are silently dropped** unless Claude Code launches with `--dangerously-load-development-channels server:claude-mesh-peers`. The only trace is a "Channel notifications skipped" line in `~/.claude/debug/*.txt`.
5. **The dev-channels flag is ignored under `-p` and the Agent SDK** — the channel never registers (no gate line in the debug log at all), so channel delivery cannot be tested headlessly. The old `CLAUDE_DRIVER` scenarios were deleted for this; verify live in an interactive session.
6. **`notifications/claude/channel/permission_request` is client→server only.** Claude Code registers inbound handlers for just `notifications/claude/channel` and `.../permission`, and renders `source="<server name>"` itself. Anything the approver must see goes out as a plain channel event; never emit a `source` meta key.
7. **`claude mcp list` and `claude mcp get` start the agent**, call `tools/list` and kill it within ~10 ms (measured on 2.1.358). The agent waits `STREAM_START_DELAY_MS` before streaming, or that short run would take queued messages. Never call either from our own code.
8. **Never write `~/.claude.json`.** Register through `claude mcp add`; reading the file is fine.
9. **The CLI must not load `.env` from the current folder.** Installed globally, it would send the bearer token to whatever `MESH_RELAY` a project sets.
10. **Tokens are checked only when a stream opens.** Any code that revokes a token or removes a user must call `fanout.disconnectUnless(...)`, or the revoked device keeps receiving messages.
11. **The admin token goes only to `~/.claude-mesh/admin-relay`** (`resolveAdminRelayUrl`). Never use the pairing or `MESH_RELAY` for it: the machine may have joined another team.
12. **`mesh claude` passes the channels flag as `--flag=value`.** Written as two arguments, the flag swallows a prompt that follows it.
13. **The dashboard polls and never opens `/v1/stream`.** A stream marks messages as delivered, so an open browser tab would take them from the person's Claude.
14. **A browser session is not a device.** It must not be able to create lasting access: routes that make a device of your own or an admin, and `/v1/auth/revoke`, refuse it with `device_token_required`. An admin's session can still invite, disconnect and remove other people, because the Team page does. An admin must not be able to add a device to someone else either, because they could then read that person's messages unnoticed.
15. **Node 26 has its own `localStorage`, which hides happy-dom's.** `dashboard.test.ts` stubs it.
16. **Go through `InboundDispatcher.receive`, not `handle`, for messages from the stream.** The roster is read once a minute; `receive` reads it again before dropping an unknown sender. Without that, everything a new teammate sent in their first minute was lost.
17. **Never relay the prompt for `respond_to_permission`.** The person who asked could approve it, and so approve their own request.

## What *not* to do

- **Don't commit tokens, `admin.token`, `*.paircode`, or `.claude-mesh/` dirs.** `.gitignore` covers them; the peer-agent refuses to start if its token file sits in a git worktree with a remote.
- **Don't change the `<channel>` tag shape or the `instructions` string** without re-reading the threat model. Both are security-critical surfaces.
- **Don't skip typecheck / test gates.** They have caught real bugs at every phase.
- **Don't assume `claude/channel` behavior from training data.** Research-preview; authoritative reference is <https://code.claude.com/docs/en/channels-reference>. v2.1.80+ (v2.1.81+ for permission relay), claude.ai login or a Claude Console API key (not Bedrock / Google Cloud / Foundry).
