import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  ByokUrlError,
  isBlockedIp,
  safeFetch,
  validateCustomBaseUrl,
  type DnsLookupFn,
} from "../ssrf";

const publicLookup: DnsLookupFn = async () => [
  { address: "93.184.216.34", family: 4 },
];

test("blocks loopback, private, metadata, NAT64 and mapped addresses", () => {
  for (const address of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "::",
    "fc00::1",
    "fe80::1",
    "ff02::1",
    "64:ff9b::7f00:1",
    "::ffff:127.0.0.1",
  ]) {
    assert.equal(isBlockedIp(address), true, address);
  }

  for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) {
    assert.equal(isBlockedIp(address), false, address);
  }
});

test("accepts a public HTTPS base URL and normalizes the trailing slash", async () => {
  const result = await validateCustomBaseUrl("https://api.example.com/v1/", {
    lookupImpl: publicLookup,
    allowInsecureLoopback: false,
  });
  assert.equal(result.url.toString(), "https://api.example.com/v1");
  assert.deepEqual(result.addresses, [{ address: "93.184.216.34", family: 4 }]);
});

test("rejects private DNS answers even when the hostname looks public", async () => {
  const lookup: DnsLookupFn = async () => [
    { address: "10.0.0.5", family: 4 },
  ];
  await assert.rejects(
    () =>
      validateCustomBaseUrl("https://api.example.com/v1", {
        lookupImpl: lookup,
        allowInsecureLoopback: false,
      }),
    ByokUrlError,
  );
});

test("rejects credentials, query strings and non-HTTPS production URLs", async () => {
  await assert.rejects(
    () =>
      validateCustomBaseUrl("https://user:pass@api.example.com/v1", {
        lookupImpl: publicLookup,
        allowInsecureLoopback: false,
      }),
    ByokUrlError,
  );
  await assert.rejects(
    () =>
      validateCustomBaseUrl("https://api.example.com/v1?key=1", {
        lookupImpl: publicLookup,
        allowInsecureLoopback: false,
      }),
    ByokUrlError,
  );
  await assert.rejects(
    () =>
      validateCustomBaseUrl("http://api.example.com/v1", {
        lookupImpl: publicLookup,
        allowInsecureLoopback: false,
      }),
    ByokUrlError,
  );
});

test("allows the development-only loopback exception", async () => {
  const dev = await validateCustomBaseUrl("http://localhost:11434/v1", {
    allowInsecureLoopback: true,
  });
  assert.equal(dev.url.toString(), "http://localhost:11434/v1");
  assert.equal(dev.insecureLoopback, true);

  await assert.rejects(
    () =>
      validateCustomBaseUrl("http://localhost:11434/v1", {
        allowInsecureLoopback: false,
      }),
    ByokUrlError,
  );
});

test("rejects literal private and metadata addresses", async () => {
  await assert.rejects(
    () =>
      validateCustomBaseUrl("https://169.254.169.254/latest", {
        allowInsecureLoopback: false,
      }),
    ByokUrlError,
  );
  await assert.rejects(
    () =>
      validateCustomBaseUrl("https://[::1]/v1", {
        allowInsecureLoopback: false,
      }),
    ByokUrlError,
  );
});

let server: Server;
let baseUrl = "";

before(async () => {
  server = createServer((request, response) => {
    if (request.url === "/redirect") {
      response.writeHead(302, { location: "https://example.com/" });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, method: request.method }));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(() => {
  server.close();
});

test("safeFetch reaches a dev loopback server and returns a Response", async () => {
  const response = await safeFetch(`${baseUrl}/ok`, { method: "GET" }, {
    allowInsecureLoopback: true,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, method: "GET" });
});

test("safeFetch returns redirects without following them", async () => {
  const response = await safeFetch(`${baseUrl}/redirect`, {}, {
    allowInsecureLoopback: true,
  });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "https://example.com/");
});

test("safeFetch refuses the loopback exception in production mode", async () => {
  await assert.rejects(
    () =>
      safeFetch(`${baseUrl}/ok`, {}, {
        allowInsecureLoopback: false,
      }),
    ByokUrlError,
  );
});
