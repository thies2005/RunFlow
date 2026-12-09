import { Agent } from 'undici';
import type { LookupOptions } from 'node:dns';
import type { LookupFunction } from 'node:net';
import { resolveHostAddresses } from '@/lib/net/dnsResolve';

const WELL_KNOWN_BASE_URLS = [
    'https://api.openai.com/v1',
    'https://api.anthropic.com',
    'https://generativelanguage.googleapis.com',
    'https://openrouter.ai/api/v1',
    'https://integrate.api.nvidia.com/v1',
    'https://open.bigmodel.cn/api/paas/v4',
];

const DEFAULT_ALLOWED_BASE_URLS = WELL_KNOWN_BASE_URLS;

function getAllowedHostnames(allowedUrls: readonly string[]): Set<string> {
    const hostnames = new Set<string>();
    for (const urlStr of allowedUrls) {
        try {
            const parsed = new URL(urlStr);
            hostnames.add(parsed.hostname.toLowerCase());
        } catch { /* skip invalid URLs */ }
    }
    return hostnames;
}

function isHostnameAllowed(hostname: string, allowedHostnames: Set<string>): boolean {
    const lower = hostname.toLowerCase();
    if (allowedHostnames.has(lower)) return true;
    const parts = lower.split('.');
    for (let i = 1; i < parts.length; i++) {
        if (allowedHostnames.has(parts.slice(i).join('.'))) return true;
    }
    return false;
}

function isPrivateIPv4Words(hi: number, lo: number): boolean {
    const a = (hi >>> 8) & 0xff;
    const b = hi & 0xff;
    const c = (lo >>> 8) & 0xff;
    const d = lo & 0xff;
    return isPrivateResolvedAddress(`${a}.${b}.${c}.${d}`);
}

/**
 * Parse an IPv6 address (with optional `::` compression and optional dotted IPv4 tail)
 * into an 8-element Uint16Array. Returns null on any malformed syntax (fail-closed).
 */
function parseIPv6(raw: string): Uint16Array | null {
    const v6 = raw.split('%')[0].trim().toLowerCase();
    if (!v6 || !v6.includes(':')) return null;

    const doubleColonIdx = v6.indexOf('::');
    if (doubleColonIdx !== v6.lastIndexOf('::')) {
        return null; // at most one :: allowed
    }

    const parseSide = (side: string, allowIpv4Tail: boolean): number[] | null => {
        if (!side) return [];
        const parts = side.split(':');
        const words: number[] = [];
        for (let i = 0; i < parts.length; i++) {
            const part = parts[i];
            if (!part) return null;
            if (part.includes('.')) {
                if (!allowIpv4Tail || i !== parts.length - 1) return null;
                const octets = part.split('.');
                if (octets.length !== 4) return null;
                const parsed = octets.map((o) => {
                    if (!/^\d{1,3}$/.test(o)) return -1;
                    const n = Number(o);
                    return n >= 0 && n <= 255 ? n : -1;
                });
                if (parsed.some((n) => n < 0)) return null;
                words.push((parsed[0] << 8) | parsed[1], (parsed[2] << 8) | parsed[3]);
            } else {
                if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
                words.push(parseInt(part, 16));
            }
        }
        return words;
    };

    let head: number[] | null;
    let tail: number[] | null = [];
    if (doubleColonIdx === -1) {
        head = parseSide(v6, true);
        if (!head || head.length !== 8) return null;
    } else {
        const left = v6.slice(0, doubleColonIdx);
        const right = v6.slice(doubleColonIdx + 2);
        head = parseSide(left, right === '');
        tail = parseSide(right, true);
        if (!head || !tail || head.length + tail.length >= 8) return null;
    }

    const out = new Uint16Array(8);
    out.set(head, 0);
    if (tail && tail.length > 0) {
        out.set(tail, 8 - tail.length);
    }
    return out;
}

function isPrivateIP(hostname: string): boolean {
    const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (clean === 'localhost' || clean === '0.0.0.0') {
        return true;
    }
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(clean) || clean.includes(':')) {
        return isPrivateResolvedAddress(clean);
    }
    return false;
}

export function validateUrl(url: string, allowedUrls: readonly string[] = DEFAULT_ALLOWED_BASE_URLS): boolean {
    try {
        const parsed = new URL(url);

        if (parsed.protocol !== 'https:') {
            return false;
        }

        if (isPrivateIP(parsed.hostname)) {
            return false;
        }

        if (parsed.hostname === '0.0.0.0' || parsed.hostname === '[::]' || parsed.hostname === 'localhost') {
            return false;
        }

        if (!parsed.hostname.includes('.')) {
            return false;
        }

        const allowedHostnames = getAllowedHostnames(allowedUrls);
        if (!isHostnameAllowed(parsed.hostname, allowedHostnames)) {
            return false;
        }

        return true;
    } catch {
        return false;
    }
}

/**
 * SSRF DNS-resolution guard.
 *
 * validateUrl/validateBaseUrl only inspect the hostname STRING: a
 * caller-controlled DNS name (an attacker's A record, or a multi-label
 * internal-only name such as metadata.google.internal) passes those checks,
 * and the raw fetch would then connect to whatever the name resolves to.
 * assertResolvesToPublicHost() closes that gap by resolving the hostname the
 * same way the subsequent fetch will (getaddrinfo) and refusing
 * private / loopback / link-local / reserved targets for IPv4 and IPv6
 * BEFORE any connection is made.
 */
function isPrivateResolvedAddress(address: string): boolean {
    const ip = address.trim().toLowerCase().replace(/^\[|\]$/g, '');

    if (!ip.includes(':')) {
        // IPv4
        const parts = ip.split('.').map(Number);
        if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
            return true; // unparseable -> fail closed
        }
        const [a, b, c] = parts;
        if (a === 0 || a === 10 || a === 127) return true;                 // this-network, private, loopback
        if (a === 169 && b === 254) return true;                           // link-local (incl. cloud metadata 169.254.169.254)
        if (a === 172 && b >= 16 && b <= 31) return true;                  // private
        if (a === 192 && b === 168) return true;                           // private
        if (a === 100 && b >= 64 && b <= 127) return true;                 // CGNAT shared range (RFC 6598)
        if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;     // protocol assignments / TEST-NET-1
        if (a === 198 && (b === 18 || b === 19)) return true;              // benchmarking (RFC 2544)
        if (a === 198 && b === 51 && c === 100) return true;               // TEST-NET-2
        if (a === 203 && b === 0 && c === 113) return true;                // TEST-NET-3
        if (a >= 224) return true;                                         // multicast / reserved / limited broadcast
        return false;
    }

    // IPv6 (canonical numeric expansion + CIDR & embedded IPv4 checks)
    const h = parseIPv6(ip);
    if (!h) {
        return true; // malformed IPv6 -> fail closed
    }

    // ::/96 covers ::/128 (unspecified), ::1/128 (loopback), and deprecated IPv4-compatible ::a.b.c.d
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
        return true;
    }

    // ::ffff:0:0/96 (IPv4-mapped) -> validate embedded IPv4
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
        return isPrivateIPv4Words(h[6], h[7]);
    }

    // ::ffff:0:0:0/96 (RFC 2765 IPv4-translated / SIIT: ::ffff:0:a.b.c.d) -> validate embedded IPv4
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
        return isPrivateIPv4Words(h[6], h[7]);
    }

    // Any other 0000::/16 address (unspecified, loopback, IPv4-compatible, reserved) is non-public
    if (h[0] === 0) {
        return true;
    }

    // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
    if (h[0] === 0x0064 && h[1] === 0xff9b && (
        (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) ||
        h[2] === 0x0001
    )) {
        return true;
    }

    // 100::/64 (discard-only)
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) {
        return true;
    }

    // 2001::/32 (Teredo), 2001:db8::/32 (documentation), 2001:10::/28 (ORCHID), 2001:20::/28 (ORCHIDv2)
    if (h[0] === 0x2001 && (
        h[1] === 0x0000 ||
        h[1] === 0x0db8 ||
        (h[1] & 0xfff0) === 0x0010 ||
        (h[1] & 0xfff0) === 0x0020
    )) {
        return true;
    }

    // 2002::/16 (6to4 tunneling)
    if (h[0] === 0x2002) {
        return true;
    }

    // fc00::/7 (ULA)
    if ((h[0] & 0xfe00) === 0xfc00) {
        return true;
    }

    // fe80::/10 (link-local) and fec0::/10 (deprecated site-local)
    if ((h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xffc0) === 0xfec0) {
        return true;
    }

    // ff00::/8 (multicast)
    if ((h[0] & 0xff00) === 0xff00) {
        return true;
    }

    return false;
}

async function assertResolvesToPublicHost(hostname: string): Promise<string[]> {
    let addresses: string[];
    try {
        addresses = await resolveHostAddresses(hostname);
    } catch {
        throw new Error(`SSRF Protection: DNS resolution failed for host: ${hostname}`);
    }
    if (addresses.length === 0) {
        throw new Error(`SSRF Protection: host did not resolve to any address: ${hostname}`);
    }
    for (const address of addresses) {
        if (isPrivateResolvedAddress(address)) {
            throw new Error(
                `SSRF Protection: Blocked request to host resolving to a private/reserved address: ${hostname} (${address})`
            );
        }
    }
    return addresses;
}

function createPinnedDispatcher(expectedHostname: string, resolvedAddresses: string[]): Agent {
    const cleanExpected = expectedHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    const normalized = resolvedAddresses.map((raw) => {
        const address = raw.trim().replace(/^\[|\]$/g, '');
        const family = address.includes(':') ? 6 : 4;
        return { address, family };
    });

    const pinnedLookup: LookupFunction = ((
        hostname: string,
        optionsOrCb: LookupOptions | ((err: NodeJS.ErrnoException | null, address: string, family: number) => void),
        maybeCb?: (err: NodeJS.ErrnoException | null, address: unknown, family?: number) => void
    ) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        const opts = typeof optionsOrCb === 'object' && optionsOrCb !== null ? optionsOrCb : undefined;
        if (!cb) return;

        const cleanHost = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
        if (cleanHost !== cleanExpected) {
            cb(new Error(`SSRF Protection: Unexpected hostname lookup during pinned fetch: ${hostname}`), '', 4);
            return;
        }

        let candidates = normalized;
        if (opts?.family === 4 || opts?.family === 6) {
            const byFamily = normalized.filter((entry) => entry.family === opts.family);
            if (byFamily.length > 0) {
                candidates = byFamily;
            }
        }

        if (opts?.all) {
            (cb as unknown as (err: null, addresses: Array<{ address: string; family: number }>) => void)(null, candidates);
            return;
        }
        const primary = candidates[0];
        cb(null, primary.address, primary.family);
    }) as LookupFunction;

    return new Agent({
        connect: {
            lookup: pinnedLookup,
        },
    });
}

export async function safeFetch(input: RequestInfo | URL, init?: RequestInit & { allowedUrls?: string[] }): Promise<Response> {
    const initialUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const allowedList = init?.allowedUrls || DEFAULT_ALLOWED_BASE_URLS;
    const MAX_REDIRECT_HOPS = 3;

    let currentUrl = initialUrl;
    let currentInit: RequestInit = { ...init, redirect: 'manual' };
    const initialOrigin = new URL(initialUrl).origin;

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
        if (!validateUrl(currentUrl, allowedList)) {
            throw new Error(`SSRF Protection: Blocked request to disallowed URL: ${currentUrl}`);
        }

        const parsedCurrent = new URL(currentUrl);
        const resolvedAddresses = await assertResolvesToPublicHost(parsedCurrent.hostname);
        const dispatcher = createPinnedDispatcher(parsedCurrent.hostname, resolvedAddresses);

        let response: Response;
        try {
            const hopInit = {
                ...currentInit,
                dispatcher,
            } as RequestInit;
            response = await fetch(hop === 0 ? input : currentUrl, hopInit);
        } catch (err) {
            await dispatcher.close().catch(() => {});
            throw err;
        }

        if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get('location');
            await Promise.resolve(response.body?.cancel()).catch(() => {});
            await dispatcher.close().catch(() => {});
            if (!location) {
                return response;
            }
            if (hop === MAX_REDIRECT_HOPS) {
                throw new Error('SSRF Protection: Too many redirects from AI provider endpoint');
            }
            const nextUrl = new URL(location, currentUrl).toString();
            if (!validateUrl(nextUrl, allowedList)) {
                throw new Error(`SSRF Protection: Blocked redirect to disallowed URL: ${nextUrl}`);
            }
            await assertResolvesToPublicHost(new URL(nextUrl).hostname);

            if (new URL(nextUrl).origin !== initialOrigin && currentInit.headers) {
                const sanitizedHeaders = new Headers(currentInit.headers);
                sanitizedHeaders.delete('authorization');
                sanitizedHeaders.delete('x-api-key');
                sanitizedHeaders.delete('x-goog-api-key');
                sanitizedHeaders.delete('cookie');
                sanitizedHeaders.delete('proxy-authorization');
                currentInit = { ...currentInit, headers: sanitizedHeaders };
            }
            if (response.status === 301 || response.status === 302 || response.status === 303) {
                currentInit = { ...currentInit, method: 'GET', body: undefined };
            }
            currentUrl = nextUrl;
            continue;
        }

        const finalUrl = response.url;
        if (finalUrl && finalUrl !== currentUrl) {
            try {
                if (!validateUrl(finalUrl, allowedList)) {
                    throw new Error(`SSRF Protection: Blocked redirect to disallowed URL: ${finalUrl}`);
                }
                await assertResolvesToPublicHost(new URL(finalUrl).hostname);
            } catch (err) {
                await Promise.resolve(response.body?.cancel()).catch(() => {});
                await dispatcher.close().catch(() => {});
                throw err;
            }
        }

        // Initiate graceful close without awaiting: undici's Agent.close() waits for
        // in-flight response bodies to finish, so awaiting here buffers/blocks streams
        // and deadlocks responses larger than the stream highWaterMark.
        void dispatcher.close().catch(() => {});
        return response;
    }

    throw new Error('SSRF Protection: Redirect limit exceeded');
}

export function validateBaseUrl(baseUrl: string, extraAllowedUrls: string[] = []): boolean {
    try {
        const url = new URL(baseUrl);

        if (url.protocol !== 'https:') {
            return false;
        }

        if (isPrivateIP(url.hostname)) {
            return false;
        }

        if (url.hostname === '0.0.0.0' || url.hostname === '[::]' || url.hostname === 'localhost' || !url.hostname.includes('.')) {
            return false;
        }

        const allAllowed = [...WELL_KNOWN_BASE_URLS, ...extraAllowedUrls];
        const allowedHostnames = getAllowedHostnames(allAllowed);
        if (!isHostnameAllowed(url.hostname, allowedHostnames)) {
            return false;
        }

        return true;
    } catch {
        return false;
    }
}
