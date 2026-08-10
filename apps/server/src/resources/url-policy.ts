import { lookup as lookupDns } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { request as requestHttps, type RequestOptions as HttpsRequestOptions } from "node:https";
import { BlockList, isIP } from "node:net";

export const externalUrlPolicyDefaults = Object.freeze({
  deadlineMs: 6_000,
  dnsTimeoutMs: 1_500,
  maxDnsAnswers: 16,
  maxRedirects: 3,
  maxResponseBytes: 64 * 1024,
  maxResponseHeaderBytes: 16 * 1024,
  maxUrlLength: 2_048,
  requestTimeoutMs: 2_500
});

export type ExternalUrlPolicyErrorCode =
  | "credentials_forbidden"
  | "dns_address_forbidden"
  | "dns_address_invalid"
  | "dns_answer_limit_exceeded"
  | "dns_no_addresses"
  | "dns_resolution_failed"
  | "dns_timeout"
  | "fragment_forbidden"
  | "hostname_forbidden"
  | "hostname_invalid"
  | "ip_literal_forbidden"
  | "redirect_limit_exceeded"
  | "redirect_location_invalid"
  | "redirect_location_missing"
  | "redirect_loop"
  | "request_aborted"
  | "request_deadline_exceeded"
  | "request_failed"
  | "request_timeout"
  | "response_invalid"
  | "response_too_large"
  | "scheme_not_https"
  | "unsafe_port"
  | "url_invalid"
  | "url_too_long";

export class ExternalUrlPolicyError extends Error {
  constructor(readonly code: ExternalUrlPolicyErrorCode, options?: ErrorOptions) {
    super(code, options);
    this.name = "ExternalUrlPolicyError";
  }
}

export interface DnsAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export type ExternalDnsLookup = (hostname: string, signal: AbortSignal) => Promise<readonly DnsAddress[]>;

export interface ResolvedExternalHttpsUrl {
  readonly url: URL;
  readonly addresses: readonly DnsAddress[];
  readonly selectedAddress: DnsAddress;
}

export interface ResolveExternalHttpsUrlOptions {
  readonly dnsTimeoutMs?: number;
  readonly lookup?: ExternalDnsLookup;
  readonly maxDnsAnswers?: number;
  readonly maxUrlLength?: number;
  readonly signal?: AbortSignal;
}

export interface PinnedHttpsTransportRequest {
  readonly address: DnsAddress;
  readonly maxResponseBytes: number;
  readonly maxResponseHeaderBytes: number;
  readonly method: "GET" | "HEAD";
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly url: URL;
}

export interface PinnedHttpsTransportResponse {
  readonly location: string | null;
  readonly receivedBytes: number;
  readonly statusCode: number;
}

export type PinnedHttpsTransport = (request: PinnedHttpsTransportRequest) => Promise<PinnedHttpsTransportResponse>;

export interface ProbeExternalHttpsUrlOptions extends ResolveExternalHttpsUrlOptions {
  readonly deadlineMs?: number;
  readonly maxRedirects?: number;
  readonly maxResponseBytes?: number;
  readonly maxResponseHeaderBytes?: number;
  readonly requestTimeoutMs?: number;
  readonly transport?: PinnedHttpsTransport;
}

export interface ExternalHttpsProbeResult {
  readonly address: DnsAddress;
  readonly finalUrl: string;
  readonly method: "GET" | "HEAD";
  readonly redirectCount: number;
  readonly requestedUrl: string;
  readonly statusCode: number;
}

const forbiddenHostnameSuffixes = [
  "alt",
  "arpa",
  "corp",
  "home",
  "home.arpa",
  "internal",
  "intranet",
  "invalid",
  "lan",
  "local",
  "localdomain",
  "localhost",
  "onion",
  "test"
] as const;

const forbiddenExampleDomains = ["example.com", "example.net", "example.org"] as const;
const redirectStatusCodes = new Set([301, 302, 303, 307, 308]);
const fallbackToGetStatusCodes = new Set([405, 501]);

const blockedIpv4Addresses = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4]
] as const) blockedIpv4Addresses.addSubnet(network, prefix, "ipv4");

const blockedIpv6Addresses = new BlockList();
const allocatedGlobalIpv6Addresses = new BlockList();
allocatedGlobalIpv6Addresses.addSubnet("2000::", 3, "ipv6");
for (const [network, prefix] of [
  ["::", 96],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
  ["5f00::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8]
] as const) blockedIpv6Addresses.addSubnet(network, prefix, "ipv6");

const defaultLookup: ExternalDnsLookup = async (hostname) => {
  const answers = await lookupDns(hostname, { all: true, verbatim: true });
  return answers.map((answer): DnsAddress => {
    if (answer.family !== 4 && answer.family !== 6) throw new ExternalUrlPolicyError("dns_address_invalid");
    return { address: answer.address, family: answer.family };
  });
};

export function parseExternalHttpsUrl(rawUrl: string, maxUrlLength: number = externalUrlPolicyDefaults.maxUrlLength): URL {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl !== rawUrl.trim() || rawUrl.includes("\0")) {
    throw new ExternalUrlPolicyError("url_invalid");
  }
  if (rawUrl.length > maxUrlLength) throw new ExternalUrlPolicyError("url_too_long");

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch (error) {
    throw new ExternalUrlPolicyError("url_invalid", { cause: error });
  }

  if (url.href.length > maxUrlLength) throw new ExternalUrlPolicyError("url_too_long");
  if (url.protocol !== "https:") throw new ExternalUrlPolicyError("scheme_not_https");
  if (url.username.length > 0 || url.password.length > 0) throw new ExternalUrlPolicyError("credentials_forbidden");
  if (rawUrl.includes("#") || url.hash.length > 0) throw new ExternalUrlPolicyError("fragment_forbidden");
  if (url.port.length > 0) throw new ExternalUrlPolicyError("unsafe_port");

  const hostname = url.hostname.toLowerCase();
  const unbracketedHostname = stripIpv6Brackets(hostname);
  if (isIP(unbracketedHostname) !== 0) throw new ExternalUrlPolicyError("ip_literal_forbidden");
  validateHostname(hostname);
  if (isForbiddenHostname(hostname)) throw new ExternalUrlPolicyError("hostname_forbidden");

  return url;
}

export function isGloballyRoutableIpAddress(address: string): boolean {
  const normalized = stripIpv6Brackets(address);
  const family = isIP(normalized);
  if (family === 4) return !blockedIpv4Addresses.check(normalized, "ipv4");
  if (family === 6) {
    return allocatedGlobalIpv6Addresses.check(normalized, "ipv6") && !blockedIpv6Addresses.check(normalized, "ipv6");
  }
  return false;
}

export async function resolveExternalHttpsUrl(rawUrl: string, options: ResolveExternalHttpsUrlOptions = {}): Promise<ResolvedExternalHttpsUrl> {
  const maxUrlLength = positiveInteger(options.maxUrlLength, externalUrlPolicyDefaults.maxUrlLength, "url_invalid");
  const dnsTimeoutMs = positiveInteger(options.dnsTimeoutMs, externalUrlPolicyDefaults.dnsTimeoutMs, "url_invalid");
  const maxDnsAnswers = positiveInteger(options.maxDnsAnswers, externalUrlPolicyDefaults.maxDnsAnswers, "url_invalid");
  const url = parseExternalHttpsUrl(rawUrl, maxUrlLength);
  const lookup = options.lookup ?? defaultLookup;

  let answers: readonly DnsAddress[];
  try {
    answers = await runBounded(
      (signal) => lookup(url.hostname, signal),
      options.signal,
      dnsTimeoutMs,
      "dns_timeout"
    );
  } catch (error) {
    if (error instanceof ExternalUrlPolicyError) throw error;
    throw new ExternalUrlPolicyError("dns_resolution_failed", { cause: error });
  }

  if (answers.length === 0) throw new ExternalUrlPolicyError("dns_no_addresses");
  if (answers.length > maxDnsAnswers) throw new ExternalUrlPolicyError("dns_answer_limit_exceeded");

  const uniqueAnswers: DnsAddress[] = [];
  const seen = new Set<string>();
  for (const answer of answers) {
    const family = isIP(answer.address);
    if (family === 0 || family !== answer.family) throw new ExternalUrlPolicyError("dns_address_invalid");
    if (!isGloballyRoutableIpAddress(answer.address)) throw new ExternalUrlPolicyError("dns_address_forbidden");
    const key = `${family}:${answer.address.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      uniqueAnswers.push({ address: answer.address, family: answer.family });
    }
  }

  const selectedAddress = uniqueAnswers[0];
  if (!selectedAddress) throw new ExternalUrlPolicyError("dns_no_addresses");
  return { url, addresses: uniqueAnswers, selectedAddress };
}

export async function probeExternalHttpsUrl(rawUrl: string, options: ProbeExternalHttpsUrlOptions = {}): Promise<ExternalHttpsProbeResult> {
  const deadlineMs = positiveInteger(options.deadlineMs, externalUrlPolicyDefaults.deadlineMs, "url_invalid");
  return runBounded(
    (signal) => executeProbe(rawUrl, options, signal),
    options.signal,
    deadlineMs,
    "request_deadline_exceeded"
  );
}

async function executeProbe(rawUrl: string, options: ProbeExternalHttpsUrlOptions, signal: AbortSignal): Promise<ExternalHttpsProbeResult> {
  const maxRedirects = nonNegativeInteger(options.maxRedirects, externalUrlPolicyDefaults.maxRedirects, "url_invalid");
  const maxResponseBytes = positiveInteger(options.maxResponseBytes, externalUrlPolicyDefaults.maxResponseBytes, "url_invalid");
  const maxResponseHeaderBytes = positiveInteger(options.maxResponseHeaderBytes, externalUrlPolicyDefaults.maxResponseHeaderBytes, "url_invalid");
  const requestTimeoutMs = positiveInteger(options.requestTimeoutMs, externalUrlPolicyDefaults.requestTimeoutMs, "url_invalid");
  const transport = options.transport ?? defaultPinnedHttpsTransport;
  const requested = parseExternalHttpsUrl(rawUrl, options.maxUrlLength ?? externalUrlPolicyDefaults.maxUrlLength);
  const visited = new Set<string>();
  let currentUrl = requested;
  let redirectCount = 0;

  while (true) {
    if (visited.has(currentUrl.href)) throw new ExternalUrlPolicyError("redirect_loop");
    visited.add(currentUrl.href);

    const resolved = await resolveExternalHttpsUrl(currentUrl.href, {
      ...(options.dnsTimeoutMs === undefined ? {} : { dnsTimeoutMs: options.dnsTimeoutMs }),
      ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
      ...(options.maxDnsAnswers === undefined ? {} : { maxDnsAnswers: options.maxDnsAnswers }),
      ...(options.maxUrlLength === undefined ? {} : { maxUrlLength: options.maxUrlLength }),
      signal
    });

    let method: "GET" | "HEAD" = "HEAD";
    let response = await invokeTransport(transport, resolved, method, signal, requestTimeoutMs, maxResponseBytes, maxResponseHeaderBytes);
    if (fallbackToGetStatusCodes.has(response.statusCode)) {
      method = "GET";
      response = await invokeTransport(transport, resolved, method, signal, requestTimeoutMs, maxResponseBytes, maxResponseHeaderBytes);
    }

    validateTransportResponse(response, maxResponseBytes);
    if (!redirectStatusCodes.has(response.statusCode)) {
      return {
        address: resolved.selectedAddress,
        finalUrl: currentUrl.href,
        method,
        redirectCount,
        requestedUrl: requested.href,
        statusCode: response.statusCode
      };
    }

    if (response.location === null) throw new ExternalUrlPolicyError("redirect_location_missing");
    let nextUrl: URL;
    try {
      if (response.location.length === 0 || response.location !== response.location.trim()) throw new Error("invalid redirect location");
      nextUrl = parseExternalHttpsUrl(new URL(response.location, currentUrl).href, options.maxUrlLength ?? externalUrlPolicyDefaults.maxUrlLength);
    } catch (error) {
      if (error instanceof ExternalUrlPolicyError && error.code !== "url_invalid") throw error;
      throw new ExternalUrlPolicyError("redirect_location_invalid", { cause: error });
    }

    if (visited.has(nextUrl.href)) throw new ExternalUrlPolicyError("redirect_loop");
    if (redirectCount >= maxRedirects) throw new ExternalUrlPolicyError("redirect_limit_exceeded");
    redirectCount += 1;
    currentUrl = nextUrl;
  }
}

async function invokeTransport(
  transport: PinnedHttpsTransport,
  resolved: ResolvedExternalHttpsUrl,
  method: "GET" | "HEAD",
  signal: AbortSignal,
  requestTimeoutMs: number,
  maxResponseBytes: number,
  maxResponseHeaderBytes: number
): Promise<PinnedHttpsTransportResponse> {
  try {
    return await runBounded(
      (requestSignal) => transport({
        address: resolved.selectedAddress,
        maxResponseBytes,
        maxResponseHeaderBytes,
        method,
        signal: requestSignal,
        timeoutMs: requestTimeoutMs,
        url: resolved.url
      }),
      signal,
      requestTimeoutMs,
      "request_timeout"
    );
  } catch (error) {
    if (error instanceof ExternalUrlPolicyError) throw error;
    throw new ExternalUrlPolicyError("request_failed", { cause: error });
  }
}

function validateTransportResponse(response: PinnedHttpsTransportResponse, maxResponseBytes: number): void {
  if (!Number.isInteger(response.statusCode) || response.statusCode < 100 || response.statusCode > 599 || !Number.isInteger(response.receivedBytes) || response.receivedBytes < 0) {
    throw new ExternalUrlPolicyError("response_invalid");
  }
  if (response.receivedBytes > maxResponseBytes) throw new ExternalUrlPolicyError("response_too_large");
}

export function buildPinnedHttpsRequestOptions(request: PinnedHttpsTransportRequest): HttpsRequestOptions {
  const headers: Record<string, string> = {
    Accept: "text/html,application/xhtml+xml,application/json;q=0.8,*/*;q=0.1",
    "Accept-Encoding": "identity",
    Connection: "close",
    Host: request.url.host,
    "User-Agent": "AdaptiveLearningAtlas/1.0 resource-link-check"
  };
  if (request.method === "GET") headers.Range = `bytes=0-${request.maxResponseBytes - 1}`;
  return {
    agent: false,
    family: request.address.family,
    headers,
    hostname: request.address.address,
    maxHeaderSize: request.maxResponseHeaderBytes,
    method: request.method,
    path: `${request.url.pathname}${request.url.search}`,
    port: 443,
    rejectUnauthorized: true,
    servername: request.url.hostname
  };
}

export const defaultPinnedHttpsTransport: PinnedHttpsTransport = async (request) => {
  if (request.signal.aborted) throw new ExternalUrlPolicyError("request_aborted");

  return new Promise<PinnedHttpsTransportResponse>((resolve, reject) => {
    let incoming: IncomingMessage | undefined;
    let receivedBytes = 0;
    let settled = false;

    const cleanup = (): void => request.signal.removeEventListener("abort", onAbort);
    const fail = (error: ExternalUrlPolicyError): void => {
      if (settled) return;
      settled = true;
      cleanup();
      incoming?.destroy();
      clientRequest.destroy();
      reject(error);
    };
    const succeed = (response: PinnedHttpsTransportResponse): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(response);
    };
    const onAbort = (): void => fail(new ExternalUrlPolicyError("request_aborted"));

    const clientRequest = requestHttps(buildPinnedHttpsRequestOptions(request), (response) => {
      incoming = response;
      let location: string | null;
      try {
        location = singleLocationHeader(response.rawHeaders);
        if (request.method === "GET") {
          const contentLength = singleContentLength(response.headers["content-length"]);
          if (contentLength !== null && contentLength > request.maxResponseBytes) {
            fail(new ExternalUrlPolicyError("response_too_large"));
            return;
          }
        }
      } catch (error) {
        fail(error instanceof ExternalUrlPolicyError ? error : new ExternalUrlPolicyError("response_invalid", { cause: error }));
        return;
      }

      response.on("data", (chunk: Buffer | string) => {
        receivedBytes += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength;
        if (receivedBytes > request.maxResponseBytes) fail(new ExternalUrlPolicyError("response_too_large"));
      });
      response.once("aborted", () => fail(new ExternalUrlPolicyError("request_failed")));
      response.once("error", (error) => fail(new ExternalUrlPolicyError("request_failed", { cause: error })));
      response.once("end", () => succeed({ location, receivedBytes, statusCode: response.statusCode ?? 0 }));
    });

    request.signal.addEventListener("abort", onAbort, { once: true });
    if (request.signal.aborted) {
      onAbort();
      return;
    }
    clientRequest.setTimeout(request.timeoutMs, () => fail(new ExternalUrlPolicyError("request_timeout")));
    clientRequest.once("error", (error) => {
      if (error instanceof ExternalUrlPolicyError) fail(error);
      else if (request.signal.aborted) fail(new ExternalUrlPolicyError("request_aborted", { cause: error }));
      else fail(new ExternalUrlPolicyError("request_failed", { cause: error }));
    });
    clientRequest.end();
  });
};

function validateHostname(hostname: string): void {
  if (hostname.length === 0 || hostname.length > 253 || hostname.endsWith(".")) throw new ExternalUrlPolicyError("hostname_invalid");
  const labels = hostname.split(".");
  if (labels.length < 2) throw new ExternalUrlPolicyError("hostname_invalid");
  for (const label of labels) {
    if (label.length === 0 || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)) {
      throw new ExternalUrlPolicyError("hostname_invalid");
    }
  }
}

function isForbiddenHostname(hostname: string): boolean {
  return forbiddenHostnameSuffixes.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`))
    || forbiddenExampleDomains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
}

function stripIpv6Brackets(value: string): string {
  return value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
}

function positiveInteger(value: number | undefined, fallback: number, code: ExternalUrlPolicyErrorCode): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved <= 0) throw new ExternalUrlPolicyError(code);
  return resolved;
}

function nonNegativeInteger(value: number | undefined, fallback: number, code: ExternalUrlPolicyErrorCode): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < 0) throw new ExternalUrlPolicyError(code);
  return resolved;
}

async function runBounded<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
  timeoutCode: ExternalUrlPolicyErrorCode
): Promise<T> {
  if (parentSignal?.aborted) throw new ExternalUrlPolicyError("request_aborted");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort: ((error: ExternalUrlPolicyError) => void) | undefined;

  const onParentAbort = (): void => {
    controller.abort();
    rejectAbort?.(new ExternalUrlPolicyError("request_aborted"));
  };
  if (parentSignal) parentSignal.addEventListener("abort", onParentAbort, { once: true });

  const boundary = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
    timer = setTimeout(() => {
      reject(new ExternalUrlPolicyError(timeoutCode));
      controller.abort();
    }, timeoutMs);
  });

  try {
    return await Promise.race([operation(controller.signal), boundary]);
  } finally {
    if (timer) clearTimeout(timer);
    if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
  }
}

function singleLocationHeader(rawHeaders: readonly string[]): string | null {
  const values: string[] = [];
  for (let index = 0; index < rawHeaders.length; index += 2) {
    if (rawHeaders[index]?.toLowerCase() === "location") {
      const value = rawHeaders[index + 1];
      if (value !== undefined) values.push(value);
    }
  }
  if (values.length > 1) throw new ExternalUrlPolicyError("redirect_location_invalid");
  return values[0] ?? null;
}

function singleContentLength(value: string | string[] | undefined): number | null {
  if (value === undefined) return null;
  if (Array.isArray(value) || !/^\d+$/.test(value)) throw new ExternalUrlPolicyError("response_invalid");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new ExternalUrlPolicyError("response_invalid");
  return parsed;
}
