# A Firewall That Undoes Itself

With the private network (ADR 0011) in place, a Server's apps and SSH can be kept off its public address. A firewall change made from the panel can lock everyone out, Dev Pulse included, so we decided the **firewall change undoes itself unless Dev Pulse can still reach the Server afterwards**.

## Decisions

- **Our own chains, never ufw.** Rules live in `DEVPULSE-INPUT` (jumped to at the top of `INPUT`) for host ports and `DEVPULSE-DOCKER` (jumped to at the top of `DOCKER-USER`, matching `--ctorigdstport`) for container ports. Our rules only drop; the first rule always lets established traffic return. ufw and other rules stay as they were.
- **Each port gets one exposure:** public (no rule), private (only from `wg0`), or localhost (only from loopback). Docker-published ports are limited through `DOCKER-USER`, so no redeploy is needed.
- **Protected ports cannot be closed:** the WireGuard UDP port and the port Dev Pulse uses to manage the Server. Building rules that would close them throws.
- **Preview first:** the page shows the exact effect ("Port 6100 will no longer be reachable at 203.0.113.5:6100"). Applying recomputes the plan and refuses if anything changed since the preview.
- **Apply with automatic undo:**
  1. Back up `iptables-save` to `/var/backups/devpulse-wireguard/` with a timestamp.
  2. Schedule `systemd-run --on-active=120` to restore the backup.
  3. Apply the rules.
  4. Probe the Server on a new SSH connection.
  5. Only if the probe works, stop the timer and save the rules. Otherwise restore the backup at once. Every result goes to the audit log (ADR 0012).
- **Survives a reboot:** the saved rules are loaded by `devpulse-firewall.service` after network, Docker and `wg-quick@wg0`. A Docker drop-in makes Docker start after `wg0`, so private binds exist.
- **SSH only via the private network** (`--dport <ssh> ! -i wg0 DROP`) is allowed only when Dev Pulse manages the Server over the network, its sidecar had a handshake in the last 3 minutes, and a device had a handshake in the last 5 minutes. Otherwise the option is disabled, with the reason shown.
- **Owner and admin only**, even for Users with servers Manage.

## Considered Options

- **Driving ufw:** it would mix our rules with the User's own, and ufw does not filter Docker-published ports.
- **Rebinding compose ports to 10.8.0.1 and redeploying:** cleaner for managed apps, but needs a deploy and does nothing for containers we do not manage. It may follow later.
- **Undo from the platform only:** fails exactly when it is needed, because the platform can no longer connect.

## Consequences

- Undoing on the Server needs systemd and `systemd-run`; the preview will not let the change be applied without them.
- A change that breaks the connection for less than 2 minutes is undone. One that breaks it later (for example after a reboot) is not.
