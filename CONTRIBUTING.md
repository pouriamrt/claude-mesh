# Contributing

Issues and pull requests are welcome. For a security problem, use [private reporting](SECURITY.md) instead of an issue.

## Running from source

You need Node 22, 24 or 26 and pnpm 10.

```bash
git clone https://github.com/pouriamrt/claude-mesh.git
cd claude-mesh
pnpm install
pnpm -r build
npm install -g ./packages/cli    # links `mesh` to this checkout
```

To try two people on one machine, give the second one a home folder of their own. This example is for macOS and Linux; on Windows, set `USERPROFILE` instead.

```bash
mesh up --host 127.0.0.1                      # terminal 1
mesh invite bob                               # terminal 2
HOME=/tmp/bob mesh join '<the invite>'
mesh send bob "hello"
HOME=/tmp/bob mesh dashboard --print
```

## Before you open a pull request

```bash
pnpm -r typecheck
pnpm -r test:ci                          # tests and coverage limits
node packages/cli/scripts/smoke.mjs      # installs the real package and runs the whole setup
```

Write the failing test first, and keep each commit to one change. CI runs the same checks on Linux, macOS and Windows.

Claude Code ignores development channels in headless sessions, so nothing automated covers the last step, from our agent into Claude. If you touch it, try it in two interactive sessions.

## Where things are

| | |
|---|---|
| `packages/shared` | The message format, the `<channel>` serializer and ids |
| `packages/relay` | The relay (Hono, SQLite, server-sent events) and the dashboard in `src/web` |
| `packages/peer-agent` | The MCP server that Claude Code starts |
| `packages/cli` | The `mesh` command, and the only package on npm. It bundles the others |
| `packages/e2e` | Scenarios across the relay and several people |

The dashboard is plain JavaScript modules without a build step, type-checked through JSDoc. Everything in `packages/relay/src/web/assets` ships, so its tests are elsewhere.

[CLAUDE.md](CLAUDE.md) lists the rules the code depends on, and [How it works](docs/how-it-works.md) explains the design.

## Adding a kind of message

1. Extend `KindSchema` in `packages/shared/src/envelope.ts`.
2. Map it to a notification in `packages/shared/src/channel.ts`.
3. Update the `CHECK` constraint in `packages/relay/src/db/schema.sql`, with a migration for existing databases.
4. Test it in all three packages.
