# Security Policy

## Reporting a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/pouriamrt/claude-mesh/security/advisories/new)
for anything sensitive. Please don't open a public issue for exploitable bugs.
Reports get a first response within 72 hours. Fixed advisories are published to
[GitHub Security Advisories](https://github.com/pouriamrt/claude-mesh/security)
with credit unless you ask otherwise.

## Supported versions

Only the latest `v0.x` release receives security fixes. Pin the relay image to
the newest tag and upgrade promptly; data in the `mesh-data` volume survives
upgrades.

## Threat model (v1)

| # | Threat | v1 mitigation |
|---|---|---|
| 1 | Peer impersonation | Relay stamps `from` from the authenticated bearer token; peer-agents cannot set it, and sender-supplied meta cannot shadow `from`, `msg_id` or `kind` in the `<channel>` tag. |
| 2 | Outsider injection | Bearer auth + team-scoped tokens on every route. |
| 3 | Relay compromise | **Out of scope in v1.** The relay is a trust anchor — a compromised relay could forge `from`. Client-side signatures are the planned v2 answer. Host it accordingly (Tailscale/private network, not the open internet). |
| 4 | Compromised peer machine | Containment + default-off permission relay + reply-storm limiter. |
| 5 | Prompt injection through legitimate peer content | `<channel>` structural containment (bodies escaped, sibling-tag forgery prevented, property-tested) + server `instructions` downgrading peer content to untrusted user input. |

## Layered defenses

1. **Relay-enforced identity** — `from` is authoritative. The `<channel>` serializer sets `from`, `msg_id`, `kind`, `in_reply_to` and `thread_root` from the authenticated envelope and strips sender meta with those names (plus `source` and `requester`).
2. **Sender gate** — inbound messages from handles missing on the `/v1/peers` roster are dropped silently.
3. **`<channel>` containment** — `<` / `>` / `&` escaped in bodies; a 500-run property test asserts escaped bodies never contain a literal `</channel>`. Every event carries a server-set `kind`; a peer permission request carries only its allow-listed attributes, and a chat cannot carry them at all.
4. **Action-tier gating** — permission relay off by default, `approval_routing = never_relay` by default, `send_to_peer` capped at 2 replies per inbound message per 10 s. The relay stores a `permission_verdict` only when it answers a live `permission_request` that was routed to the sender (never the requester), goes back to the requester, and carries the same `request_id`. Verdicts fail closed: anything but `behavior: "allow"` reaches Claude Code as `deny`.
5. **Audit** — every message and permission event persisted; JSON access logs.

## Operational defaults worth knowing

- The dashboard signs in with a link that works once, within two minutes. The browser session lasts 24 hours and ends when the device it came from is revoked. It can't add devices, create admins or revoke that device. The page loads nothing from other sites, and its content security policy blocks inline scripts and HTML built from text.
- `mesh dashboard` hands the link to your browser as a command-line argument, which other users of the same computer can see for a moment. On a shared computer, use `mesh dashboard --print`.
- The dashboard shows each person only their own messages, admins included. Only you can add a device of your own. An admin can reset someone, which disconnects them, so they notice; whoever pairs next gets none of the earlier messages.
- The relay's operator can read the database, and so every message. Messages are kept until you delete them ([how](docs/hosting.md#backing-up-and-deleting-old-messages)).
- `/health` and `/metrics` need no sign-in. They show message and connection counts, not names or content.
- Token files are written mode `0600`; the peer-agent refuses to start if its token sits inside a git worktree with a remote (anti-`git push` leak).
- Tokens are never logged, never passed to child processes via env, never shown to the model.
- A remote peer's approval never bypasses the local user: the local permission dialog always opens too, first answer wins.
- On the approving side, a teammate's request reaches Claude as a `kind="permission_request"` channel event. The `instructions` tell Claude to show it to its own user and call `respond_to_permission` only with the verdict that user gives. With permission relay off, inbound requests are dropped before Claude sees them. Claude Code's own prompt for that call is never relayed, so a requester can't approve their own request through you.
- Revocation is immediate: `mesh admin disable-user <handle>` also ends the streams that person has open.
- The admin token is sent only to the relay it was saved with, unless you pass `--relay`.
- `POST /v1/auth/pair` allows 20 attempts a minute per address and logs each failure as `pair.failed`.

## Known limitations

- `claude/channel` is a research preview; the wire contract may move under us across Claude Code releases.
- The admin token is a single-secret failure mode. Rotate it; keep it off teammate laptops.
- On plain `http://`, anyone who can watch the network can copy a token. A private address such as `192.168.1.20` can also belong to another machine on another network, which would then be sent your token. Use Tailscale or HTTPS.
- Run one relay per team. Two `mesh up` processes on the same data don't pass live messages to each other.
- Single region, no HA.
