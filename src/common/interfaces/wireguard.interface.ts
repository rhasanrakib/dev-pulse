import type { WG_FIREWALL_MODES, WG_HUB_STATUSES } from '../constants/wireguard.constants';

export type WgFirewallMode = (typeof WG_FIREWALL_MODES)[number];
export type WgHubStatus = (typeof WG_HUB_STATUSES)[number];

/** What WG_PREFLIGHT_SCRIPT found on a server. */
export interface WgPreflight {
  osId: string;
  osLike: string;
  osPretty: string;
  root: boolean;
  wgTools: boolean;
  kernelWg: boolean;
  /** wg0.conf: absent, written by Dev Pulse, or someone else's. */
  conf: 'none' | 'devpulse' | 'foreign';
  keyExists: boolean;
  up: boolean;
  ufw: 'active' | 'inactive' | 'absent';
  iptables: boolean;
  addrs: { cidr: string; dev: string }[];
  routes: string[];
}

/** The preview of enabling the hub: problems block it, steps say exactly what happens. */
export interface WgHubPlan {
  ok: boolean;
  problems: string[];
  steps: string[];
  firewall: WgFirewallMode;
  /** iptables is there: route between peers and NAT full-tunnel traffic. */
  forward: boolean;
  address: string;
  listenPort: number;
  subnet: string;
}

/** A `[Peer]` section of a wg0.conf. */
export interface WgPeerLine {
  name: string;
  publicKey: string;
  allowedIps: string[];
  keepalive?: number;
}

export interface WgApplyResult {
  publicKey: string;
  listenPort: number;
}

export interface WgStatus {
  installed: boolean;
  up: boolean;
  enabled: boolean;
  publicKey: string | null;
  listenPort: number | null;
  address: string | null;
}

export type WgPeerKind = (typeof import('../constants/wireguard.constants').WG_PEER_KINDS)[number];
export type WgTunnel = (typeof import('../constants/wireguard.constants').WG_TUNNELS)[number];

/** What a device's config needs, apart from the private key the browser keeps. */
export interface WgClientConfigInput {
  address: string;
  subnet: string;
  hubPublicKey: string;
  endpoint: string;
  listenPort: number;
  tunnel: WgTunnel;
}

/** One peer's line from WG_DUMP_SCRIPT. */
export interface WgPeerStat {
  publicKey: string;
  endpoint: string | null;
  latestHandshake: Date | null;
  rxBytes: number;
  txBytes: number;
}

export type WgExposure = (typeof import('../constants/wireguard.constants').WG_EXPOSURES)[number];

/** A port something listens on, from WG_FW_SCAN_SCRIPT. */
export interface WgFwPort {
  proto: 'tcp' | 'udp';
  port: number;
  /** Addresses it is bound to, e.g. 0.0.0.0, ::, 127.0.0.1. */
  binds: string[];
  /** Containers that publish it, when Docker does. */
  containers: string[];
  kind: 'host' | 'docker';
}

export interface WgFwScan {
  ports: WgFwPort[];
  tools: { iptables: boolean; systemdRun: boolean; dockerUser: boolean };
}

/** Who may reach a port. */
export interface WgFwWanted {
  proto: 'tcp' | 'udp';
  port: number;
  exposure: WgExposure;
}

export interface WgFwPlan {
  ok: boolean;
  problems: string[];
  steps: string[];
}
