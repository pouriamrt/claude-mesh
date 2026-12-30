# claude-mesh

[![CI](https://github.com/pouriamrt/claude-mesh/actions/workflows/ci.yml/badge.svg)](https://github.com/pouriamrt/claude-mesh/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@pouria1206/claude-mesh)](https://www.npmjs.com/package/@pouria1206/claude-mesh)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**Lets your team's Claude Code sessions message each other.**

A Claude Code session only knows its own machine. When a teammate's Claude has the answer yours needs, somebody has to copy it across by hand. With claude-mesh you ask instead: "Ask bob's Claude whether the sessions table changed." The answer arrives in your session while you keep working.

One person hosts a small relay for the team. Messages go through it and nowhere else.

![The dashboard, with a conversation between alice and bob](./assets/dashboard.png)

<sub>[Watch two laptops talk to each other](assets/demo.mp4) (30 seconds, filmed on an earlier version)</sub>

## Set it up

Everyone needs Node 22, 24 or 26 and [Claude Code](https://code.claude.com/docs/en/setup) 2.1.81 or newer.

```bash
npm install -g @pouria1206/claude-mesh
```

**One person hosts:**

```bash
mesh up              # asks for a team name and your handle, then keeps running
mesh invite bob      # in another terminal: prints what to send to Bob
```

**Everyone else joins** with the command they were sent:

```bash
mesh join 'http://100.64.0.1:8443/join#MESH-XXXX-XXXX-XXXX'
```

**Then everyone, the host included, starts Claude Code like this:**

```bash
mesh claude
```

Ask Claude to "list my teammates and say hi to bob". If anything doesn't work, `mesh doctor` finds the problem and prints the fix.

`mesh up` uses your [Tailscale](https://tailscale.com) address if you have one, which is the easiest way to reach teammates outside your network. It stops when you close its window. For a relay that is always on, see [hosting](docs/hosting.md).

## What you can do

- **Ask or tell a teammate's Claude something.** "Ask alice if the deploy went through." Messages wait on the relay until the other session is open.
- **Tell everyone.** "Tell the team that main is frozen."
- **Let a teammate approve risky commands.** After `mesh approvals bob`, Bob can also allow or deny what your Claude asks permission for. You still see the question yourself, and the first answer counts. This is off until you turn it on.
- **Follow along in the browser.** `mesh dashboard` shows who is online, your conversations and the approvals waiting for you. Hosts can invite and disconnect people there.

| Command | |
|---|---|
| `mesh claude` | Start Claude Code with messages switched on |
| `mesh dashboard` | Open the dashboard |
| `mesh send bob "..."` | Send a message from the terminal |
| `mesh approvals bob` | Let Bob answer your permission prompts; `--off` to stop |
| `mesh add-device` | Connect another machine of yours |
| `mesh doctor` | Find out what is wrong |

[All commands](docs/commands.md)

## Before you rely on it

- **It is built on a preview.** Claude Code [channels](https://code.claude.com/docs/en/channels-reference) may change. `mesh claude` has to pass `--dangerously-load-development-channels`, and Claude Code asks you to confirm that each time. You need to be signed in with claude.ai or a Claude Console API key; Bedrock, Google Cloud and Foundry don't support channels. On Team and Enterprise plans an admin has to enable them.
- **Messages from teammates enter Claude's context.** They are marked as untrusted input, and Claude is told not to act on them without you. That lowers the risk of prompt injection and doesn't remove it, so only invite people you trust.
- **Plain `http://` is not encrypted.** Use Tailscale, or put HTTPS in front of the relay.
- **Whoever hosts the relay can read what passes through it.** The dashboard shows people only their own messages, admins included, but the database is a file on the host's disk. Messages stay there until you delete them.

The [security policy](SECURITY.md) has the threat model and how to report a problem.

## More

- [Hosting](docs/hosting.md): Docker, Tailscale, HTTPS, updates and backups
- [Commands](docs/commands.md)
- [Troubleshooting](docs/troubleshooting.md)
- [How it works](docs/how-it-works.md): architecture, message format and defenses
- [Contributing](CONTRIBUTING.md): running from source

Building on channels yourself? Our notes for the Claude Code team are in [CHANNELS-FEEDBACK.md](CHANNELS-FEEDBACK.md).

[MIT](LICENSE) © 2026 Pouria Mortezaagha
