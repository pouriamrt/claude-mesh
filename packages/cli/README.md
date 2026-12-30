# claude-mesh

Lets your team's Claude Code sessions message each other through a small relay that one of you hosts.

```bash
npm install -g claude-mesh

# host
mesh up                  # start the relay
mesh invite bob          # print the command to send to Bob

# teammate
mesh join '<invite>'

# everyone
mesh claude              # start Claude Code with messages switched on
mesh doctor              # find out what is wrong, and how to fix it
```

You need Node 22, 24 or 26 and Claude Code 2.1.81 or newer, signed in with claude.ai or a Claude Console API key. Bedrock, Google Cloud and Foundry don't support channels.

## Before you rely on it

- It is built on Claude Code channels, a research preview that may change. `mesh claude` has to start Claude with `--dangerously-load-development-channels`, and Claude Code asks you to confirm that.
- Messages from teammates enter Claude's context. They are marked as untrusted input, but only invite people you trust.
- Plain `http://` traffic is not encrypted. Use Tailscale, or put HTTPS in front of the relay and pass `--url`.

Docker hosting, the security model and the full command reference are in the [main README](https://github.com/pouriamrt/claude-mesh#readme).
