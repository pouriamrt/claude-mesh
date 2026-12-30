# Hosting the relay

Pick the way that fits how much the relay has to be up:

| | Runs while | Good for |
|---|---|---|
| `mesh up` | its terminal is open | trying it out, pairing up for a day |
| [Docker](#docker) | the machine is on | a team that uses it daily |

Either way, one relay holds one team.

## Which address to use

- **Tailscale (easiest).** Traffic is encrypted and nothing is open to the internet. `mesh up` uses your Tailscale address by itself.
- **Your local network.** Works, but `http://` is not encrypted: anyone who can watch the network can copy a token and act as that person. An address like `192.168.1.20` can also belong to a different machine on another network.
- **The internet.** Put HTTPS in front, and give people that address: `mesh up --url https://mesh.example.com`. Don't expose plain `http://`.

### Tailscale

1. Everyone installs [Tailscale](https://tailscale.com) and signs in. A teammate doesn't need to join your network: [share only the relay machine](https://tailscale.com/kb/1084/sharing/) with them.
2. Connect Tailscale, then run `mesh up`.
3. Invite people with `mesh invite`. On their machine, `curl http://<relay address>:8443/health` prints `{"ok":true}` if they can reach it.

For HTTPS, run `mesh up --host 127.0.0.1 --url https://<machine>.<tailnet>.ts.net` and `tailscale serve --bg 8443`. We have not tested long sessions through `tailscale serve`; if messages stall, use the plain Tailscale address. Don't use `tailscale funnel`, which publishes the relay to the internet.

## Docker

The image is `ghcr.io/pouriamrt/claude-mesh/relay`. Pin a version instead of `latest` for a relay your team depends on.

1. Create the team. It asks for a name, your handle and your display name.

   ```bash
   docker volume create mesh-data
   docker run --rm -it -v mesh-data:/data ghcr.io/pouriamrt/claude-mesh/relay:latest init
   ```

2. Start the relay. Replace `100.64.0.1` with the address your team will use. A bare `-p 8443:8443` would listen on every network the machine is on.

   ```bash
   docker run -d --name mesh-relay --restart unless-stopped \
     -p 100.64.0.1:8443:8443 -v mesh-data:/data \
     ghcr.io/pouriamrt/claude-mesh/relay:latest
   ```

3. Read the two secrets that `init` wrote. The admin token controls the whole team, so don't send it to anyone.

   ```bash
   docker run --rm -v mesh-data:/data alpine cat /data/admin.token
   docker run --rm -v mesh-data:/data alpine cat /data/<your-handle>.paircode
   ```

4. On your own machine, save the admin token to a file, import it, delete the file, and join:

   ```bash
   npm install -g @pouria1206/claude-mesh
   mesh admin bootstrap --token-file ./admin.token --relay http://100.64.0.1:8443
   rm ./admin.token
   mesh join 'http://100.64.0.1:8443/join#<the pair code>'
   ```

From here `mesh invite`, `mesh dashboard` and `mesh claude` work as usual.

For HTTPS with your own domain, [`docker/`](../docker) has a Compose file with Caddy. Copy `Caddyfile.example` to `Caddyfile` and put your domain in it.

| Setting | Default | |
|---|---|---|
| `PORT` | `8443` in the image | |
| `HOST` | `0.0.0.0` | Inside a container, `-p` decides who can reach it |
| `MESH_DATA` | `/data` | Folder of the database |
| `MESH_INACTIVE_DAYS` | `30` | People who have been away this long are removed. `0` turns that off. Admins are never removed |

## People and devices

| | |
|---|---|
| Invite someone | `mesh invite bob`, or the Team page of `mesh dashboard` |
| Connect another machine of your own | `mesh add-device`, run on a machine that is already connected |
| A laptop was lost | `mesh admin disable-user bob`. Every device of theirs stops working at once. `mesh invite bob --reset` lets them back in |
| Disconnect one device | The Team page, or `mesh admin revoke-token <id>` |
| See what happened | `mesh admin audit --since 2027-01-01T00:00:00Z` |

A reset replaces every device that person has. Whoever uses the new invite sees none of the earlier messages, so that a host can't use a reset to read someone's mail. That includes messages that were still waiting; ask the sender to repeat them. Disconnecting a device also cancels that person's unused invites.

## Updating

Run `npm install -g @pouria1206/claude-mesh@latest`, then restart `mesh up` and Claude Code. For Docker:

```bash
docker pull ghcr.io/pouriamrt/claude-mesh/relay:latest
docker rm -f mesh-relay      # the data is in the volume
# then start it again as in step 2
```

### From v0.1

Teams, pairings and messages carry over. Update the relay first, then every machine.

1. **The relay.** Docker: as above. From source: stop it, then start it on the same data and address with `MESH_DATA=<path to .mesh-data> mesh up --host <address>`.
2. **Every machine.** v0.1 was linked from a clone, and npm stops with `EEXIST` while that link is there:

   ```bash
   npm rm -g @claude-mesh/peer-agent
   npm install -g @pouria1206/claude-mesh
   mesh doctor
   ```

   `mesh doctor` reports that Claude Code points to an old location, and prints two commands that fix it. After that, start sessions with `mesh claude`.
3. **The host.** Save the admin token again, because it is now only sent to the relay it was saved with: `mesh admin bootstrap --token-file <path to admin.token> --relay <url>`.

The `mesh` command no longer reads `.env`. If you set `MESH_RELAY` there, set it in your shell.

## Backing up, and deleting old messages

Everything is in one SQLite database: `~/.claude-mesh/relay/mesh.sqlite` with `mesh up`, `/data/mesh.sqlite` in Docker. Stop the relay, then copy that file and any `-wal` and `-shm` files beside it. The copy contains your team's messages, so store it like a password.

The relay never deletes messages by itself. To remove old ones, stop it and run:

```bash
sqlite3 mesh.sqlite "DELETE FROM message WHERE sent_at < '2027-01-01'; VACUUM;"
```
