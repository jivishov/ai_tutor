import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildPinnedHttpsRequestOptions,
  ExternalUrlPolicyError,
  isGloballyRoutableIpAddress,
  parseExternalHttpsUrl,
  probeExternalHttpsUrl,
  resolveExternalHttpsUrl,
  type DnsAddress,
  type ExternalDnsLookup,
  type PinnedHttpsTransport
} from "./url-policy.js";

const publicIpv4: DnsAddress = { address: "93.184.216.34", family: 4 };
const secondPublicIpv4: DnsAddress = { address: "1.1.1.1", family: 4 };
const safeLookup: ExternalDnsLookup = async () => [publicIpv4];

afterEach(() => {
  vi.useRealTimers();
});

describe("external HTTPS URL parsing", () => {
  it("accepts a normalized public HTTPS hostname and the default port", () => {
    expect(parseExternalHttpsUrl("https://www.openai.com:443/docs?q=one").href).toBe("https://www.openai.com/docs?q=one");
  });

  it.each([
    ["http://www.openai.com", "scheme_not_https"],
    ["https://user:secret@www.openai.com", "credentials_forbidden"],
    ["https://www.openai.com/path#section", "fragment_forbidden"],
    ["https://www.openai.com/#", "fragment_forbidden"],
    ["https://www.openai.com:444", "unsafe_port"],
    ["https://127.0.0.1", "ip_literal_forbidden"],
    ["https://2130706433", "ip_literal_forbidden"],
    ["https://0x7f000001", "ip_literal_forbidden"],
    ["https://0177.0.0.1", "ip_literal_forbidden"],
    ["https://[::1]", "ip_literal_forbidden"],
    ["https://localhost", "hostname_invalid"],
    ["https://service.local", "hostname_forbidden"],
    ["https://service.internal", "hostname_forbidden"],
    ["https://service.home.arpa", "hostname_forbidden"],
    ["https://example.com", "hostname_forbidden"],
    ["https://sub.example.net", "hostname_forbidden"],
    ["https://single-label", "hostname_invalid"],
    ["https://www.openai.com.", "hostname_invalid"],
    [" https://www.openai.com", "url_invalid"]
  ])("rejects %s", (rawUrl, code) => {
    expect(() => parseExternalHttpsUrl(rawUrl)).toThrowError(expect.objectContaining({ code }));
  });

  it("enforces the canonical URL length bound", () => {
    expect(() => parseExternalHttpsUrl(`https://www.openai.com/${"a".repeat(2_100)}`)).toThrowError(
      expect.objectContaining({ code: "url_too_long" })
    );
  });
});

describe("global address classification", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.1.1",
    "172.16.0.1",
    "192.0.0.1",
    "192.0.2.1",
    "192.88.99.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "239.255.255.255",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
    "64:ff9b:1::1",
    "100::1",
    "2001::1",
    "2001:db8::1",
    "2002:c000:201::",
    "3fff::1",
    "4000::1",
    "5f00::1",
    "8000::1",
    "e000::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fec0::1",
    "ff02::1"
  ])("rejects non-global address %s", (address) => {
    expect(isGloballyRoutableIpAddress(address)).toBe(false);
  });

  it.each(["1.1.1.1", "8.8.8.8", "93.184.216.34", "2001:4860:4860::8888", "2606:4700:4700::1111"])(
    "accepts globally routable address %s",
    (address) => {
      expect(isGloballyRoutableIpAddress(address)).toBe(true);
    }
  );

  it("rejects malformed addresses", () => {
    expect(isGloballyRoutableIpAddress("not-an-address")).toBe(false);
  });
});

describe("DNS validation", () => {
  it("validates every DNS answer before selecting a pinned address", async () => {
    const lookup = vi.fn<ExternalDnsLookup>(async () => [publicIpv4, { address: "10.0.0.8", family: 4 }]);
    await expect(resolveExternalHttpsUrl("https://resources.openai.com", { lookup })).rejects.toMatchObject({ code: "dns_address_forbidden" });
    expect(lookup).toHaveBeenCalledOnce();
  });

  it("deduplicates validated answers and pins the first answer", async () => {
    const resolved = await resolveExternalHttpsUrl("https://resources.openai.com/path", {
      lookup: async () => [publicIpv4, publicIpv4, secondPublicIpv4]
    });
    expect(resolved.selectedAddress).toEqual(publicIpv4);
    expect(resolved.addresses).toEqual([publicIpv4, secondPublicIpv4]);
  });

  it.each([
    [async () => [], "dns_no_addresses"],
    [async () => [{ address: "8.8.8.8", family: 6 as const }], "dns_address_invalid"],
    [async () => Array.from({ length: 17 }, (_, index) => ({ address: `8.8.8.${index + 1}`, family: 4 as const })), "dns_answer_limit_exceeded"]
  ] as const)("rejects invalid DNS output", async (lookup, code) => {
    await expect(resolveExternalHttpsUrl("https://resources.openai.com", { lookup })).rejects.toMatchObject({ code });
  });

  it("wraps resolver failures without disclosing their text", async () => {
    const lookup: ExternalDnsLookup = async () => { throw new Error("private resolver detail"); };
    await expect(resolveExternalHttpsUrl("https://resources.openai.com", { lookup })).rejects.toMatchObject({
      code: "dns_resolution_failed",
      message: "dns_resolution_failed"
    });
  });

  it("applies an absolute resolver timeout even when the resolver ignores abort", async () => {
    vi.useFakeTimers();
    const pending = resolveExternalHttpsUrl("https://resources.openai.com", {
      dnsTimeoutMs: 25,
      lookup: async () => new Promise<readonly DnsAddress[]>(() => undefined)
    });
    const assertion = expect(pending).rejects.toMatchObject({ code: "dns_timeout" });
    await vi.advanceTimersByTimeAsync(25);
    await assertion;
  });
});

describe("manual bounded probing", () => {
  it("revalidates DNS and pins a validated address on every redirect hop", async () => {
    const lookup = vi.fn<ExternalDnsLookup>(async (hostname) => hostname === "start.openai.com" ? [publicIpv4] : [secondPublicIpv4]);
    const transport = vi.fn<PinnedHttpsTransport>(async (request) => request.url.hostname === "start.openai.com"
      ? { location: "https://finish.openai.com/final", receivedBytes: 0, statusCode: 302 }
      : { location: null, receivedBytes: 0, statusCode: 204 });

    await expect(probeExternalHttpsUrl("https://start.openai.com/resource", { lookup, transport })).resolves.toEqual({
      address: secondPublicIpv4,
      finalUrl: "https://finish.openai.com/final",
      method: "HEAD",
      redirectCount: 1,
      requestedUrl: "https://start.openai.com/resource",
      statusCode: 204
    });
    expect(lookup.mock.calls.map(([hostname]) => hostname)).toEqual(["start.openai.com", "finish.openai.com"]);
    expect(transport.mock.calls.map(([request]) => request.address)).toEqual([publicIpv4, secondPublicIpv4]);
  });

  it("rejects a redirect whose fresh DNS answer becomes private before a second request", async () => {
    const lookup: ExternalDnsLookup = async (hostname) => hostname === "start.openai.com"
      ? [publicIpv4]
      : [{ address: "169.254.169.254", family: 4 }];
    const transport = vi.fn<PinnedHttpsTransport>(async () => ({
      location: "https://private-target.com/latest/meta-data",
      receivedBytes: 0,
      statusCode: 302
    }));

    await expect(probeExternalHttpsUrl("https://start.openai.com", { lookup, transport })).rejects.toMatchObject({ code: "dns_address_forbidden" });
    expect(transport).toHaveBeenCalledOnce();
  });

  it("rejects redirect loops, missing locations, invalid locations, and redirect overflow", async () => {
    const loopTransport: PinnedHttpsTransport = async (request) => ({
      location: request.url.hostname === "one.openai.com" ? "https://two.openai.com" : "https://one.openai.com/",
      receivedBytes: 0,
      statusCode: 302
    });
    await expect(probeExternalHttpsUrl("https://one.openai.com", { lookup: safeLookup, transport: loopTransport })).rejects.toMatchObject({ code: "redirect_loop" });

    await expect(probeExternalHttpsUrl("https://one.openai.com", {
      lookup: safeLookup,
      transport: async () => ({ location: null, receivedBytes: 0, statusCode: 301 })
    })).rejects.toMatchObject({ code: "redirect_location_missing" });

    await expect(probeExternalHttpsUrl("https://one.openai.com", {
      lookup: safeLookup,
      transport: async () => ({ location: "http://private-target.com", receivedBytes: 0, statusCode: 302 })
    })).rejects.toMatchObject({ code: "scheme_not_https" });

    await expect(probeExternalHttpsUrl("https://one.openai.com", {
      lookup: safeLookup,
      maxRedirects: 0,
      transport: async () => ({ location: "https://two.openai.com", receivedBytes: 0, statusCode: 302 })
    })).rejects.toMatchObject({ code: "redirect_limit_exceeded" });
  });

  it("uses a range-bounded GET only when HEAD is unsupported", async () => {
    const transport = vi.fn<PinnedHttpsTransport>(async (request) => request.method === "HEAD"
      ? { location: null, receivedBytes: 0, statusCode: 405 }
      : { location: null, receivedBytes: 64, statusCode: 200 });
    const result = await probeExternalHttpsUrl("https://resources.openai.com", { lookup: safeLookup, transport });
    expect(result.method).toBe("GET");
    expect(transport.mock.calls.map(([request]) => request.method)).toEqual(["HEAD", "GET"]);
  });

  it("rejects a transport response beyond the configured body bound", async () => {
    await expect(probeExternalHttpsUrl("https://resources.openai.com", {
      lookup: safeLookup,
      maxResponseBytes: 32,
      transport: async () => ({ location: null, receivedBytes: 33, statusCode: 200 })
    })).rejects.toMatchObject({ code: "response_too_large" });
  });

  it("applies per-request and overall deadlines even when an injected transport ignores abort", async () => {
    vi.useFakeTimers();
    const transport: PinnedHttpsTransport = async () => new Promise(() => undefined);

    const requestTimeout = probeExternalHttpsUrl("https://resources.openai.com", {
      deadlineMs: 1_000,
      lookup: safeLookup,
      requestTimeoutMs: 25,
      transport
    });
    const requestAssertion = expect(requestTimeout).rejects.toMatchObject({ code: "request_timeout" });
    await vi.advanceTimersByTimeAsync(25);
    await requestAssertion;

    const deadline = probeExternalHttpsUrl("https://resources.openai.com", {
      deadlineMs: 20,
      lookup: safeLookup,
      requestTimeoutMs: 1_000,
      transport
    });
    const deadlineAssertion = expect(deadline).rejects.toMatchObject({ code: "request_deadline_exceeded" });
    await vi.advanceTimersByTimeAsync(20);
    await deadlineAssertion;
  });

  it("builds production request options against the validated IP while retaining origin SNI and Host", () => {
    const options = buildPinnedHttpsRequestOptions({
      address: publicIpv4,
      maxResponseBytes: 1_024,
      maxResponseHeaderBytes: 4_096,
      method: "GET",
      signal: new AbortController().signal,
      timeoutMs: 500,
      url: new URL("https://resources.openai.com/path?q=one")
    });
    expect(options).toMatchObject({
      agent: false,
      family: 4,
      hostname: publicIpv4.address,
      maxHeaderSize: 4_096,
      method: "GET",
      path: "/path?q=one",
      port: 443,
      rejectUnauthorized: true,
      servername: "resources.openai.com"
    });
    expect(options.headers).toMatchObject({ Host: "resources.openai.com", Range: "bytes=0-1023" });
    expect(options.headers).not.toHaveProperty("Authorization");
    expect(options.headers).not.toHaveProperty("Cookie");
    expect(options.headers).not.toHaveProperty("Referer");

    const headOptions = buildPinnedHttpsRequestOptions({
      address: publicIpv4,
      maxResponseBytes: 1_024,
      maxResponseHeaderBytes: 4_096,
      method: "HEAD",
      signal: new AbortController().signal,
      timeoutMs: 500,
      url: new URL("https://resources.openai.com/path")
    });
    expect(headOptions.headers).not.toHaveProperty("Range");
  });

  it("honors caller cancellation", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(probeExternalHttpsUrl("https://resources.openai.com", { lookup: safeLookup, signal: controller.signal })).rejects.toMatchObject({
      code: "request_aborted"
    });
  });
});

describe("public errors", () => {
  it("uses bounded codes as messages", () => {
    const error = new ExternalUrlPolicyError("request_failed", { cause: new Error("private detail") });
    expect(error.message).toBe("request_failed");
    expect(error.name).toBe("ExternalUrlPolicyError");
  });
});
