/** Builds a Web URL exclusively from a NAS IP, a TCP port and a Web protocol. */
export function accessUrl(hostIp, port, protocol = 'http') {
  if (typeof hostIp !== 'string' || !Number.isInteger(port) || port < 1 || port > 65535 ||
      (protocol !== 'http' && protocol !== 'https')) return null;
  const ipv6 = hostIp.includes(':') && /^[a-f0-9:.]+$/i.test(hostIp);
  if (!ipv6 && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostIp)) return null;
  try {
    return new URL(`${protocol}://${ipv6 ? `[${hostIp}]` : hostIp}:${port}/`).href;
  } catch {
    return null;
  }
}

/** Returns unique reachable candidates from host listeners or published host ports. */
export function accessPorts(container, hostIp) {
  if (container.status !== 'running') return [];
  const ports = (container.ports ?? []).filter(port => port.proto === 'tcp').map(port => {
    if (port.kind === 'host-listen') return port.port;
    if (port.kind === 'mapped') return port.hostPort;
    return null;
  });
  return [...new Set(ports.filter(port => accessUrl(hostIp, port)))].sort((a, b) => a - b);
}

/** Resolves a current default using the browser preference and discovered ports. */
export function resolveAccess(ports, preference) {
  if (preference) {
    const { port, protocol } = preference;
    if (ports.includes(port) && (protocol === 'http' || protocol === 'https')) return preference;
    return null;
  }
  return ports.length === 1 ? { port: ports[0], protocol: 'http' } : null;
}
