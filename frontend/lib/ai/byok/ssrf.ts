/**
 * SSRF-safe custom provider URLs.
 *
 * A student-supplied base URL is untrusted input. Production accepts only
 * HTTPS public hosts, rejects embedded credentials and query/hash fragments,
 * resolves every A/AAAA record, blocks loopback/private/link-local/metadata/
 * NAT64/6to4 targets, and pins the validated address for the actual request so
 * DNS rebinding cannot swap it after validation. Redirects are never followed.
 *
 * The only exception is a development-only `http://localhost` / `127.0.0.1`
 * URL (`NODE_ENV !== "production"`), which lets a student point at a local
 * OpenAI-compatible server such as Ollama.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

export type DnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family: number }>>;

type Env = Record<string, string | undefined>;

export type SafeUrlOptions = {
  env?: Env;
  lookupImpl?: DnsLookupFn;
  allowInsecureLoopback?: boolean;
};

export type SafeUrlAddress = { address: string; family: 4 | 6 };

export type SafeBaseUrl = {
  url: URL;
  addresses: SafeUrlAddress[];
  /** True only for the development-only http loopback exception. */
  insecureLoopback: boolean;
};

export type ByokUrlErrorCode =
  | "invalid_url"
  | "insecure_protocol"
  | "credentials"
  | "query"
  | "blocked_host"
  | "dns_failed"
  | "redirect"
  | "timeout"
  | "network"
  | "too_large";

export class ByokUrlError extends Error {
  readonly code: ByokUrlErrorCode;

  constructor(code: ByokUrlErrorCode, message: string) {
    super(message);
    this.name = "ByokUrlError";
    this.code = code;
  }
}

const defaultLookup: DnsLookupFn = (hostname, options) =>
  dnsLookup(hostname, options) as Promise<
    Array<{ address: string; family: number }>
  >;

function isProduction(env: Env): boolean {
  return (env.NODE_ENV ?? process.env.NODE_ENV) === "production";
}

function bareHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
}

function ipv4Octets(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) =>
    /^\d{1,3}$/.test(part) ? Number(part) : Number.NaN,
  );
  return octets.every(
    (value) => Number.isInteger(value) && value >= 0 && value <= 255,
  )
    ? octets
    : null;
}

function isBlockedIpv4(address: string): boolean {
  const octets = ipv4Octets(address);
  if (octets === null) return true;
  const [a, b, c] = octets;

  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local + metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay anycast
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // documentation
  if (a === 203 && b === 0 && c === 113) return true; // documentation
  if (a >= 224) return true; // multicast + reserved + broadcast

  return false;
}

/** `::ffff:127.0.0.1` / `::ffff:7f00:1` -> dotted IPv4, when present. */
function mappedIpv4(lower: string): string | null {
  if (!lower.startsWith("::ffff:")) return null;
  const rest = lower.slice("::ffff:".length);
  if (rest.includes(".")) return rest;
  const groups = rest.split(":");
  if (groups.length !== 2) return null;
  const high = Number.parseInt(groups[0], 16);
  const low = Number.parseInt(groups[1], 16);
  if (!Number.isInteger(high) || !Number.isInteger(low)) return null;
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

function isBlockedIpv6(address: string): boolean {
  const lower = address.toLowerCase().split("%")[0];
  if (lower === "::" || lower === "::1") return true;
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA
  if (
    lower.startsWith("fe8") ||
    lower.startsWith("fe9") ||
    lower.startsWith("fea") ||
    lower.startsWith("feb")
  ) {
    return true; // link-local
  }
  if (lower.startsWith("ff")) return true; // multicast
  if (lower.startsWith("2001:db8")) return true; // documentation
  if (lower.startsWith("2002:")) return true; // 6to4
  if (lower.startsWith("64:ff9b:")) return true; // NAT64
  if (lower.startsWith("2001:0:")) return true; // Teredo
  if (lower === "100::" || lower.startsWith("100::")) return true; // discard

  const mapped = mappedIpv4(lower);
  if (mapped !== null) return isBlockedIpv4(mapped);
  return false;
}

/** True for anything that must never be reached from a user-supplied URL. */
export function isBlockedIp(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isBlockedIpv4(address);
  if (family === 6) return isBlockedIpv6(address);
  return true;
}

function isLoopbackAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const octets = ipv4Octets(address);
    return octets !== null && octets[0] === 127;
  }
  return address.toLowerCase() === "::1";
}

function isLoopbackHostname(hostname: string): boolean {
  const host = bareHostname(hostname);
  if (host === "localhost") return true;
  return isIP(host) !== 0 && isLoopbackAddress(host);
}

function normalizeUrl(url: URL): URL {
  const copy = new URL(url.toString());
  copy.pathname = copy.pathname.replace(/\/+$/, "") || "/";
  copy.hash = "";
  copy.search = "";
  return copy;
}

/**
 * Validate a custom base URL and return its resolved addresses. The URL is
 * normalized (no trailing slash); callers append their provider path.
 */
export async function validateCustomBaseUrl(
  input: string,
  options: SafeUrlOptions = {},
): Promise<SafeBaseUrl> {
  const raw = input.trim();
  if (raw.length < 8 || raw.length > 2048) {
    throw new ByokUrlError("invalid_url", "Enter a valid base URL.");
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ByokUrlError("invalid_url", "Enter a valid base URL.");
  }

  if (url.username !== "" || url.password !== "") {
    throw new ByokUrlError(
      "credentials",
      "The base URL must not include a username or password.",
    );
  }
  if (url.search !== "" || url.hash !== "") {
    throw new ByokUrlError(
      "query",
      "The base URL must not include a query or fragment.",
    );
  }

  const env = options.env ?? process.env;
  const allowInsecureLoopback =
    options.allowInsecureLoopback ?? !isProduction(env);
  const hostname = bareHostname(url.hostname);
  const loopback = isLoopbackHostname(hostname);

  if (url.protocol === "http:") {
    if (!allowInsecureLoopback || !loopback) {
      throw new ByokUrlError(
        "insecure_protocol",
        "The base URL must use HTTPS.",
      );
    }
  } else if (url.protocol !== "https:") {
    throw new ByokUrlError(
      "insecure_protocol",
      "The base URL must use HTTPS.",
    );
  }

  if (loopback) {
    if (!allowInsecureLoopback) {
      throw new ByokUrlError("blocked_host", "That host is not allowed.");
    }
    const address = hostname.includes(":") ? "::1" : "127.0.0.1";
    return {
      url: normalizeUrl(url),
      addresses: [{ address, family: address === "::1" ? 6 : 4 }],
      insecureLoopback: url.protocol === "http:",
    };
  }

  const literalFamily = isIP(hostname);
  if (literalFamily !== 0) {
    if (isBlockedIp(hostname)) {
      throw new ByokUrlError("blocked_host", "That host is not allowed.");
    }
    return {
      url: normalizeUrl(url),
      addresses: [
        { address: hostname, family: literalFamily === 6 ? 6 : 4 },
      ],
      insecureLoopback: false,
    };
  }

  const lookup = options.lookupImpl ?? defaultLookup;
  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new ByokUrlError(
      "dns_failed",
      "That base URL's host could not be resolved.",
    );
  }
  if (resolved.length === 0) {
    throw new ByokUrlError(
      "dns_failed",
      "That base URL's host could not be resolved.",
    );
  }

  const addresses: SafeUrlAddress[] = [];
  for (const entry of resolved) {
    const family = isIP(entry.address);
    if (family === 0 || isBlockedIp(entry.address)) {
      throw new ByokUrlError("blocked_host", "That host is not allowed.");
    }
    addresses.push({
      address: entry.address,
      family: family === 6 ? 6 : 4,
    });
  }

  return {
    url: normalizeUrl(url),
    addresses,
    insecureLoopback: false,
  };
}

export type SafeFetchOptions = SafeUrlOptions & {
  timeoutMs?: number;
  maxBytes?: number;
};

/**
 * Fetch a custom-provider URL with the validated address pinned into the
 * socket's DNS lookup. Redirects are returned as-is for the adapter to reject;
 * they are never followed.
 */
export async function safeFetch(
  input: string | URL,
  init: RequestInit = {},
  options: SafeFetchOptions = {},
): Promise<Response> {
  const target = new URL(input.toString());
  if (target.search !== "" || target.hash !== "") {
    throw new ByokUrlError(
      "query",
      "The provider request must not include a query or fragment.",
    );
  }

  const validated = await validateCustomBaseUrl(
    `${target.origin}${target.pathname}`,
    options,
  );
  const pinned = validated.addresses[0];
  if (pinned === undefined) {
    throw new ByokUrlError("dns_failed", "That host could not be resolved.");
  }

  const headers = new Headers(init.headers);
  const headerRecord: Record<string, string> = {};
  headers.forEach((value, key) => {
    headerRecord[key] = value;
  });

  const body = typeof init.body === "string" ? init.body : undefined;
  if (body !== undefined) {
    headerRecord["content-length"] = String(Buffer.byteLength(body));
  }

  const method = init.method ?? "GET";
  const isHttps = target.protocol === "https:";
  const hostname = bareHostname(target.hostname);
  const port = target.port === "" ? (isHttps ? 443 : 80) : Number(target.port);
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxBytes = options.maxBytes ?? 1_000_000;

  return await new Promise<Response>((resolve, reject) => {
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    const requestFn = isHttps ? httpsRequest : httpRequest;
    const request = requestFn(
      {
        protocol: target.protocol,
        hostname,
        port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: headerRecord,
        servername: isHttps && isIP(hostname) === 0 ? hostname : undefined,
        lookup: (_host, lookupOptions, callback) => {
          if ((lookupOptions as { all?: boolean }).all) {
            callback(null, [{ address: pinned.address, family: pinned.family }]);
            return;
          }
          callback(null, pinned.address, pinned.family);
        },
        signal: init.signal ?? undefined,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let total = 0;
        response.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            request.destroy(
              new ByokUrlError("too_large", "The provider response was too large."),
            );
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          if (settled) return;
          settled = true;
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(response.headers)) {
            if (value === undefined) continue;
            responseHeaders.set(
              key,
              Array.isArray(value) ? value.join(", ") : String(value),
            );
          }
          resolve(
            new Response(Buffer.concat(chunks), {
              status: response.statusCode ?? 502,
              headers: responseHeaders,
            }),
          );
        });
        response.on("error", (error) =>
          fail(
            new ByokUrlError(
              "network",
              error instanceof Error ? error.message : "The provider request failed.",
            ),
          ),
        );
      },
    );

    request.setTimeout(timeoutMs, () => {
      request.destroy(
        new ByokUrlError("timeout", "The provider request timed out."),
      );
    });
    request.on("error", (error) => {
      if (error instanceof ByokUrlError) {
        fail(error);
        return;
      }
      fail(
        new ByokUrlError(
          "network",
          error instanceof Error ? error.message : "The provider request failed.",
        ),
      );
    });

    if (body !== undefined) request.write(body);
    request.end();
  });
}
