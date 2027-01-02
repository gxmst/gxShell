import type { types } from "../../wailsjs/go/models";

export function filterProfiles(profiles: types.Profile[], query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return profiles;
  return profiles.filter(profile => {
    const { name, host, username, group, port, tags } = profile;
    const address = `${username}@${host}:${port || 22}`;
    return [name, host, group, username, address, ...(tags || [])].join(" ").toLowerCase().includes(needle);
  });
}

export function parsePort(text: string) {
  text = text.trim();
  const port = /^\d+$/.test(text) ? Number(text) : 0;
  return port >= 1 && port <= 65535 ? port : 0;
}

// Leave omitted fields out of the patch so an address without a port keeps
// the one the user entered. IPv6 with a port must use brackets.
export function parseConnectionAddress(raw: string) {
  const value = raw.trim();
  const delimiter = value.lastIndexOf("@");
  const username = delimiter < 0 ? "" : value.slice(0, delimiter);
  if (delimiter >= 0 && !/^[\w.-]+(?:[@\\][\w.-]+)*$/.test(username)) return null;
  const address = value.slice(delimiter + 1);
  const hostPort = /^(?:\[([^\]]+)\]|([\w.-]+))(?::(\d+))?$/.exec(address);
  const portText = hostPort?.[3];
  const host = hostPort?.[1] || hostPort?.[2] || address;
  if (!hostPort || host.includes(":")) {
    const ipv6 = /^([a-f\d:.]+)(?:%[\w.-]+)?$/i.exec(host);
    if (!ipv6 || !ipv6[1].includes(":")) return null;
    try { new URL("http://[" + ipv6[1] + "]/"); } catch { return null; }
  } else if (!/^[\w.-]+$/.test(host)) return null;
  if (!host.includes(":") && !/[A-Za-z0-9]/.test(host)) return null;
  const port = portText && parsePort(portText);
  if (portText && !port) return null;
  return { host, ...(username && { username }), ...(port && { port }) };
}
