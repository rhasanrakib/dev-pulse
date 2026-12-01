import ipaddr from 'ipaddr.js';

export function isValidIpOrCidr(entry: string): boolean {
  const trimmed = entry.trim();
  if (!trimmed) return false;

  if (trimmed.includes('/')) {
    try {
      ipaddr.parseCIDR(trimmed);
      return true;
    } catch {
      return false;
    }
  }

  return ipaddr.isValid(trimmed);
}

export function parseAllowedIps(input: string | string[]): string[] {
  const entries: string[] = [];
  if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === 'string') {
        const parts = item
          .split(/[\r\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        entries.push(...parts);
      }
    }
  } else if (typeof input === 'string') {
    const parts = input
      .split(/[\r\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    entries.push(...parts);
  }
  return Array.from(new Set(entries));
}

export function isIpAllowed(clientIp: string, allowedIps: string[]): boolean {
  if (!allowedIps || allowedIps.length === 0) {
    return true; // Empty allowlist means unrestricted
  }

  if (!clientIp) {
    return false;
  }

  let clientAddr: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    clientAddr = ipaddr.process(clientIp.trim());
  } catch {
    return false;
  }

  for (const allowed of allowedIps) {
    const trimmed = allowed.trim();
    if (!trimmed) continue;

    if (trimmed.includes('/')) {
      try {
        const [range, prefixLength] = ipaddr.parseCIDR(trimmed);
        if (clientAddr.kind() === range.kind()) {
          if (clientAddr.match([range, prefixLength])) {
            return true;
          }
        }
      } catch {
        // Skip malformed entries in allowlist
        continue;
      }
    } else {
      try {
        const allowedAddr = ipaddr.process(trimmed);
        if (clientAddr.toString() === allowedAddr.toString()) {
          return true;
        }
      } catch {
        continue;
      }
    }
  }

  return false;
}
