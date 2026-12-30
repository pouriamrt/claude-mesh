# Troubleshooting

Start with `mesh doctor`. It checks Node, Claude Code, the registration, your pairing and the relay, and prints the fix.

## Messages don't arrive

**Claude has the `send_to_peer` tool, but messages never show up.** Claude Code was started without channels. Use `mesh claude`, and confirm when it asks about development channels.

**It still doesn't work with `mesh claude`.** Channels need a claude.ai login or a Claude Console API key; Bedrock, Google Cloud and Foundry don't support them. On Team and Enterprise plans an admin has to enable channels. `mesh claude --debug` writes the reason to `~/.claude/debug/`: search for "Channel notifications skipped".

**A message says "Not delivered yet", or `mesh send` prints `"delivered_at": null`.** The other person has no session open. They get it when they start one.

**You are using `claude -p` or the Agent SDK.** Channels only exist in interactive sessions.

## Joining

**`mesh: command not found`.** npm's global folder isn't on your PATH. `npm prefix -g` shows where it is; `mesh` is in its `bin` folder (on Windows, in the folder itself).

**The invite is refused.** It works once, for 24 hours. The host can make a new one with `mesh invite <handle> --reset`, which disconnects the devices that person already has.

**The relay can't be reached.** Open `http://<relay address>:8443/health` on the machine that has the problem. If there is no `{"ok":true}`, check that `mesh up` is still running, that both machines are on the same Tailscale network, and the host's firewall.

**`mesh up` can't use its address.** With Tailscale, connect it before starting the relay.

**"token file is inside a git worktree with a remote".** This is deliberate, so that a token can't be pushed by accident. Move `~/.claude-mesh` out of the repository.

## Dashboard

**Nothing opens.** Run `mesh dashboard --print` and paste the link into a browser within two minutes.

**"Your session has ended."** Sessions last 24 hours, and end when the device is disconnected. Run `mesh dashboard` again.

**There is no Team page.** Only the person who holds the admin token sees it.

## Still stuck

[Open an issue](https://github.com/pouriamrt/claude-mesh/issues) with the output of `mesh doctor`. For security problems, use the [private form](../SECURITY.md) instead.
