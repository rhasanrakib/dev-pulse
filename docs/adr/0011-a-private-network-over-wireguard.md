# A Private Network over WireGuard

Apps, databases and SSH on our Servers were reachable on their public addresses. We decided to give the organization **one private network** built on WireGuard: one managed Server is the **hub**, and devices and other Servers join it as **peers**. Dev Pulse writes the hub's config over SSH, like nginx files, and never holds a private key.

## Decisions

- **One network per organization** (`wireguard_networks`, a single document). Its subnet defaults to `10.8.0.0/24`, must be a private IPv4 range from /16 to /29, and is fixed once a hub exists, because every address comes from it.
- **One hub** (`wireguard_hubs`): a Server running `wg0` (wg-quick), listening on UDP 51820. It takes the subnet's first address. Ubuntu and Debian only for now.
- **Private keys stay where they are made.** The hub's key is made on the hub (`wg genkey` into `/etc/wireguard/wg0.key`). Dev Pulse sends wg0.conf with a placeholder where the key goes, and the server fills it in from its key file. Dev Pulse never reads wg0.conf back, never uses the first line of `wg show dump` (it holds the private key), and hides anything shaped like a key in operation logs and audit entries. Only public keys are stored.
- **Preview, then apply.** Turning the hub on reads the server first (OS, root, existing wg0.conf, ufw, addresses already in use) and shows each step. The preview is kept in Redis for 15 minutes; applying it reads the server again and refuses if anything differs.
- **Never overwrite what is not ours.** A wg0.conf without Dev Pulse's first-line marker is left alone. A changed wg0.conf is backed up to `/var/backups/devpulse-wireguard/` with a timestamp before it is replaced, and applied with `wg syncconf` so wg0 is not restarted.
- **Firewall:** if ufw is active, Dev Pulse adds one `ufw allow <port>/udp` rule and changes nothing else in ufw. Without ufw, wg0's PostUp/PostDown add and remove one iptables rule. Later firewall work (exposure per port) uses chains of our own and the DOCKER-USER chain, not ufw.
- **Devices** (`wireguard_peers`, kind `device`): the browser makes the key pair with WebCrypto X25519 and sends only the public key. Dev Pulse gives the device the next free address (the hub has the first), adds a `[Peer]` with a `/32` to the hub and applies it live, then returns the config without its private key; the browser fills it in and shows it once, with a download and a QR code drawn in the page. Split tunnel routes only the subnet; full tunnel routes everything and needs iptables on the hub (IP forwarding plus NAT for the subnet only).
- **Revoking** marks the peer revoked first, then rewrites the hub's config and applies it with `wg syncconf`, so the device's next packet is refused. A revoked address is not handed out again for 24 hours, so a lost device's old config can't reach whoever gets it next.
- Handshakes and traffic come from `wg show wg0 dump`, filtered on the server so the interface line (private key) and preshared keys are never sent. The page polls every 30 seconds; results are reused for 20 seconds.
- **Servers as peers**: a managed Server joins like the hub does (preview, then apply): it makes its own key, gets the next free address, and connects out to the hub with `PersistentKeepalive = 25`, so nothing is opened on it. Leaving removes it from the hub first, then stops wg0 and moves its wg0.conf to the backups.
- **Dev Pulse on the network** runs a WireGuard sidecar (`docker-compose.private-network.yml`); the app shares its network namespace. The sidecar makes the platform key in a volume only it mounts and publishes the public key and its status to a shared folder. Dev Pulse writes a config template there; the sidecar accepts only plain WireGuard settings (no PostUp or other hooks), fills in the key and applies it.
- **Management path per Server**: public (SSH to `host`) or private (SSH to its address on the network). Switching to private needs a recent handshake from the sidecar, and both directions are tested on a new SSH connection first; nothing changes if the test fails. A Server managed privately can't leave the network, and Dev Pulse can't disconnect, until it is switched back.
- Changes run as background operations under a per-Server Redis lock, with output streamed from Redis and kept for a day, like certbot runs.
- WireGuard pages are in the Servers Area. Firewall and SSH changes will be for owners and admins only.

## Considered Options

- **A network per Tag**: more isolation, but every Server and device in several networks, with a hub each. One network covers the need; access per peer can come later.
- **Keys made by Dev Pulse**: simpler to write, but every server key would pass through and sit in our database.
- **Tailscale or Netbird**: less to build, but a third party in the path and per-user pricing.

## Consequences

- The hub is a single point of failure for the network; SSH over the public address keeps working, so Dev Pulse never loses the Server.
- A Server that is the hub can't be removed from Dev Pulse.
- IPv6, Windows and macOS hubs, and several hubs are out of scope.
