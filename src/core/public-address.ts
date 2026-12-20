import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP } from 'node:net';

const NOT_PUBLIC = new BlockList();
for (const [network, bits] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4],
] as const)
	NOT_PUBLIC.addSubnet(network, bits, 'ipv4');
// IPv4-mapped addresses (::ffff:a.b.c.d) are checked against the IPv4 ranges above; these carry an IPv4 address some other way, or none.
for (const [network, bits] of [
	['::', 96],
	['::1', 128],
	['64:ff9b::', 96],
	['64:ff9b:1::', 48],
	['100::', 64],
	['2001::', 32],
	['2001:db8::', 32],
	['2002::', 16],
	['fc00::', 7],
	['fe80::', 10],
	['fec0::', 10],
	['ff00::', 8],
] as const)
	NOT_PUBLIC.addSubnet(network, bits, 'ipv6');

export function isPublicAddress(address: string): boolean {
	const family = isIP(address);
	if (!family) return false;
	return !NOT_PUBLIC.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

export type Allow = (address: string) => boolean;

/** Resolves to allowed addresses only, so the connection can only be made to one of them. */
export function guardedLookup(allow: Allow) {
	return (hostname: string, options: { family?: number | string; all?: boolean; hints?: number }, callback: (...args: unknown[]) => void) => {
		const family = options.family === 'IPv4' ? 4 : options.family === 'IPv6' ? 6 : Number(options.family) || 0;
		dnsLookup(hostname, { all: true, family, hints: options.hints }, (error, addresses: LookupAddress[]) => {
			if (error) return callback(error);
			const allowed = addresses.filter((entry) => allow(entry.address));
			if (!allowed.length) return callback(Object.assign(new Error(`${hostname} is not on the public internet`), { code: 'ENOTPUBLIC' }));
			if (options.all) callback(null, allowed);
			else callback(null, allowed[0].address, allowed[0].family);
		});
	};
}
