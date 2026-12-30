# Commands

`mesh <command> --help` shows a command's options. `mesh --version` shows which version you have.

## Every day

| Command | |
|---|---|
| `mesh claude [arguments]` | Start Claude Code with messages switched on. Everything after `claude` is passed on, so `mesh claude --resume` works |
| `mesh dashboard [--print]` | Open the dashboard, signed in. `--print` shows the link instead, for a machine without a browser. The link works once, for two minutes. A browser asks you to confirm the first time |
| `mesh send <to> <text>` | Send a message. Put the text in quotes. `'@team'` reaches everyone |
| `mesh doctor` | Check this machine and print how to fix what is wrong |

To send text that starts with a dash, put `--` first: `mesh send bob -- --help`.

## Approvals

| Command | |
|---|---|
| `mesh approvals` | Show who may answer your permission prompts |
| `mesh approvals bob` | Let Bob answer them |
| `mesh approvals --team` | Let anyone on the team answer them |
| `mesh approvals --off` | Only you. This is the default |
| `mesh respond <request id> allow\|deny [--reason "..."]` | Answer a teammate's request from the terminal |

Restart Claude Code after changing this. The question always appears on your own screen too, and the first answer counts. Whoever may answer can let your Claude run commands on your machine.

## Setting up

| Command | |
|---|---|
| `mesh up` | Host a relay. Options: `--host`, `--port`, `--url` (the public address, if it differs), `--team`, `--handle`, `--force` |
| `mesh invite <handle>` | Print an invite. It works once, for 24 hours. `--reset` replaces the devices that person has; `--yes` skips the question |
| `mesh join '<invite>'` | Join a team. `--label` names this device; `--force` replaces the team this machine is on |
| `mesh add-device` | Print the command that connects another machine of yours |
| `mesh pair <pair code> --relay <url>` | Like `join`, with a bare pair code |

## Managing a relay

These need the admin token, which `mesh up` saves for you.

| Command | |
|---|---|
| `mesh admin bootstrap --token-file <path> --relay <url>` | Save the admin token of a relay that runs elsewhere |
| `mesh admin add-user --handle <handle>` | Like `invite`, but prints a bare pair code. `--display-name`, `--tier human\|admin`, `--force` |
| `mesh admin disable-user <handle>` | Disconnect someone at once |
| `mesh admin delete-user <handle>` | Delete them, so the handle is free again |
| `mesh admin purge-inactive [--days 30]` | Delete everyone who has been away that long |
| `mesh admin revoke-token <id>` | Disconnect one device |
| `mesh admin audit [--since <ISO date>]` | Show the audit log |

## Which relay a command talks to

`mesh invite` and `mesh admin` use the relay that was saved with the admin token. `mesh send` and `mesh respond` use the one you joined, unless the `MESH_RELAY` shell variable is set. `--relay <url>` overrides both. No command reads a `.env` file, because the project you happen to be in could then redirect your token.
