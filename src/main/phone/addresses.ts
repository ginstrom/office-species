/**
 * Which of this computer's addresses phones may be offered, and which are on a
 * VPN. Electron free: `os.networkInterfaces()` is handed in.
 */
import { BlockList, isIP } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';

export type Interfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

/** `utun*` on a Mac (NetBird's too), and these on Linux. */
const TUNNEL = /^(utun|wt|wg|tun|tailscale)\d*$/;

function ranges(...subnets: [string, number][]): BlockList {
  const list = new BlockList();
  for (const [net, bits] of subnets) list.addSubnet(net, bits, isIP(net) === 6 ? 'ipv6' : 'ipv4');
  return list;
}
/** Private, CGNAT (which NetBird uses) and unique local IPv6. */
const PRIVATE = ranges(['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['fc00::', 7]);
const LOOPBACK = ranges(['127.0.0.0', 8], ['::1', 128]);

const family = (address: string): 'ipv4' | 'ipv6' | null => {
  const version = isIP(address);
  return version === 0 || address.includes('%') ? null : version === 4 ? 'ipv4' : 'ipv6';
};
const within = (list: BlockList, address: string): boolean => {
  const type = family(address);
  return type !== null && list.check(address, type);
};

/** This computer itself, however it is spelled. */
export const isLoopback = (address: string): boolean => within(LOOPBACK, address);

/** One address, and never a public one or all of them. Loopback is for tests and the fixture. */
export const canServeOn = (address: string): boolean => within(PRIVATE, address) || within(LOOPBACK, address);

/** The names of the interfaces that have this address. */
function holders(address: string, interfaces: Interfaces): string[] {
  const type = family(address);
  if (!type) return [];
  const wanted = new BlockList();
  wanted.addAddress(address, type);
  return Object.entries(interfaces).filter(([, list]) => list?.some((i) => family(i.address) === type && wanted.check(i.address, type))).map(([name]) => name);
}

export const hasAddress = (address: string, interfaces: Interfaces): boolean => holders(address, interfaces).length > 0;

export const isVpnAddress = (address: string, interfaces: Interfaces): boolean =>
  canServeOn(address) && holders(address, interfaces).some((name) => TUNNEL.test(name));

/** What setup offers, VPN addresses first. */
export function listAddresses(interfaces: Interfaces): { address: string; name: string; vpn: boolean }[] {
  return Object.entries(interfaces)
    .flatMap(([name, list]) => (list ?? []).filter((i) => within(PRIVATE, i.address)).map((i) => ({ address: i.address, name, vpn: TUNNEL.test(name) })))
    .sort((a, b) => Number(b.vpn) - Number(a.vpn));
}
