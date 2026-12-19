# The WireGuard sidecar that puts Dev Pulse itself on the private network
# (ADR 0011). The Dev Pulse container shares its network namespace
# (`network_mode: service:wg`). Its private key is made here, kept in the
# `wg-key` volume, and never shown to the app.
FROM alpine:3.20
RUN apk add --no-cache wireguard-tools-wg-quick iproute2 iptables
COPY entrypoint.sh /usr/local/bin/devpulse-wg
RUN chmod 755 /usr/local/bin/devpulse-wg
ENTRYPOINT ["/usr/local/bin/devpulse-wg"]
