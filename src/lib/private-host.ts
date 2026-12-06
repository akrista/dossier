const IPV4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/;

/** This computer, or an address on a home, office, or internal cloud network: loopback, RFC1918, link-local/metadata, CGNAT, single-label, or .local/.lan/.internal/.home.arpa. */
export function isPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  const mappedV4 = /^\[?::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\]?$/.exec(lower);
  const candidate = mappedV4 ? mappedV4[1] : lower;
  const ip = IPV4.exec(candidate);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  const bareV6 = lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : null;
  if (bareV6 !== null) {
    if (bareV6 === "::" || bareV6 === "::1" || bareV6.startsWith("fc") || bareV6.startsWith("fd") || /^fe[89ab]/.test(bareV6)) {
      return true;
    }
  }
  return !lower.includes(".") || /\.(local|lan|internal|home\.arpa)$/.test(lower);
}

/** Whether an address is on this computer or its network (E34, ST3); one that can't be read isn't. */
export function isPrivateAddress(address: string): boolean {
  const url = URL.canParse(address) ? new URL(address) : null;
  return url !== null && isPrivateHost(url.hostname);
}
