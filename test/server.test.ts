/**
 * Local verification of the paywall surface. No funds involved: these assertions cover the
 * 402 challenge an agent receives, the price and asset it is quoted, the facilitator's
 * advertised kind, and the free endpoints.
 */

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { Keypair } from "@stellar/stellar-sdk";
import { USDC_TESTNET_ADDRESS } from "@x402/stellar";
import { createApp, settlementResourcePath } from "../api/src/app.js";
import { loadConfig } from "../api/src/config.js";
import { parseAddress } from "../api/src/lib/address.js";
import { calcWithholding } from "../api/src/lib/withholding.js";
import { addBusinessDays } from "../api/src/lib/businessDays.js";
import { parseDate } from "../api/src/lib/dates.js";

let server: Server;
let base = "";
let ledgerDir = "";

before(async () => {
  ledgerDir = await mkdtemp(join(tmpdir(), "korea-ledger-"));
  const config = loadConfig({
    PAY_TO: Keypair.random().publicKey(),
    FACILITATOR_SECRET: Keypair.random().secret(),
    LEDGER_PATH: join(ledgerDir, "ledger.json"),
    WEB_DIR: "web",
  });
  const { app } = createApp(config);
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(ledgerDir, { recursive: true, force: true });
});

test("health reports the network and the pay-to account", async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "ok");
  assert.equal(body.network, "stellar:testnet");
  assert.match(body.pay_to, /^G[A-Z0-9]{55}$/);
});

test("meta lists the three paid endpoints with prices", async () => {
  const meta = await fetch(`${base}/v1/meta`).then((r) => r.json());
  assert.equal(meta.network, "stellar:testnet");
  assert.equal(meta.asset.contract, USDC_TESTNET_ADDRESS);
  assert.equal(meta.endpoints.length, 3);
  const prices = Object.fromEntries(meta.endpoints.map((e: { path: string; price: string }) => [e.path, e.price]));
  assert.equal(prices["/v1/business-days"], "$0.005");
  assert.equal(prices["/v1/withholding"], "$0.01");
  assert.equal(prices["/v1/address"], "$0.005");
});

test("unpaid request returns a 402 challenge with the Stellar price", async () => {
  const res = await fetch(`${base}/v1/business-days?operation=add&date=2026-12-24&days=5`, {
    headers: { accept: "application/json" },
  });
  assert.equal(res.status, 402);

  const header = res.headers.get("payment-required") ?? res.headers.get("x-payment-required");
  const body = await res.json();
  const challenge = header ? JSON.parse(Buffer.from(header, "base64").toString("utf8")) : body;

  assert.equal(challenge.x402Version, 2);
  const option = challenge.accepts[0];
  assert.equal(option.scheme, "exact");
  assert.equal(option.network, "stellar:testnet");
  assert.equal(option.asset, USDC_TESTNET_ADDRESS);
  assert.equal(option.amount, "50000"); // $0.005 at 7 decimals
  assert.match(option.payTo, /^G[A-Z0-9]{55}$/);
  assert.ok(option.maxTimeoutSeconds > 0);
});

test("withholding endpoint quotes one cent", async () => {
  const res = await fetch(`${base}/v1/withholding?amount=1100000&type=business&vat=true`, {
    headers: { accept: "application/json" },
  });
  assert.equal(res.status, 402);
  const header = res.headers.get("payment-required") ?? res.headers.get("x-payment-required");
  const challenge = JSON.parse(Buffer.from(header as string, "base64").toString("utf8"));
  assert.equal(challenge.accepts[0].amount, "100000"); // $0.01
});

test("facilitator advertises the Stellar exact scheme", async () => {
  const supported = await fetch(`${base}/facilitator/supported`).then((r) => r.json());
  const kind = supported.kinds.find((k: { network: string; scheme: string }) => k.network === "stellar:testnet");
  assert.ok(kind, "stellar:testnet kind missing");
  assert.equal(kind.scheme, "exact");
  assert.equal(kind.x402Version, 2);
});

test("settled calls are filed under the path that was paid for", () => {
  const payloadOnly = {
    paymentPayload: { resource: { url: "http://127.0.0.1:8080/v1/withholding?amount=1100000&type=business" } },
  } as unknown as Parameters<typeof settlementResourcePath>[0];
  assert.equal(settlementResourcePath(payloadOnly), "/v1/withholding");

  const fromRequest = {
    paymentPayload: {},
    transportContext: {
      request: {
        path: "/v1/business-days",
        decodedPath: "/v1/business-days",
        routePattern: "GET /v1/business-days",
        adapter: { getPath: () => "/v1/business-days", getUrl: () => "http://127.0.0.1:8080/v1/business-days?days=5" },
      },
    },
  } as unknown as Parameters<typeof settlementResourcePath>[0];
  assert.equal(settlementResourcePath(fromRequest), "/v1/business-days");

  // x402 v2 never puts a resource on PaymentRequirements, so a bare context must not silently pass.
  const empty = {} as unknown as Parameters<typeof settlementResourcePath>[0];
  assert.equal(settlementResourcePath(empty), "unknown");
});

test("ledger starts empty and the demo page is served", async () => {
  const ledger = await fetch(`${base}/ledger`).then((r) => r.json());
  assert.equal(ledger.count, 0);
  const demo = await fetch(`${base}/demo`);
  assert.equal(demo.status, 200);
  assert.match(await demo.text(), /Pay-per-call Korea Data/);
});

/* ------------------------------------------------ the data the API sells */

test("business-day answer behind the paywall is correct", () => {
  // mirrors the handler: 5 business days after 2026-12-24 skips Christmas and New Year
  const result = addBusinessDays(parseDate("2026-12-24"), 5);
  assert.equal(result.result, "2027-01-04");
  assert.ok(result.skipped.some((s) => s.date === "2026-12-25"));
});

test("withholding answer behind the paywall is correct", () => {
  const result = calcWithholding({ amount: 1_100_000, incomeType: "business", amountIncludesVat: true });
  assert.equal(result.supply_value, 1_000_000);
  assert.equal(result.total_withheld, 33_000);
  assert.equal(result.net_payment, 1_067_000);
});

test("address normalization splits a Korean address", () => {
  const parsed = parseAddress("(04524) 서울 중구 세종대로 110 4층");
  assert.equal(parsed.postal_code, "04524");
  assert.equal(parsed.sido?.full, "서울특별시");
  assert.equal(parsed.sigungu, "중구");
  assert.equal(parsed.road, "세종대로");
  assert.equal(parsed.building_number?.main, "110");
  assert.equal(parsed.detail, "4층");
  assert.equal(parsed.normalized, "서울특별시 중구 세종대로 110 4층");
});

test("address normalization handles a lot-number address", () => {
  const parsed = parseAddress("서울 강남구 역삼동 123-45 2층");
  assert.equal(parsed.sido?.short, "서울");
  assert.equal(parsed.sigungu, "강남구");
  assert.equal(parsed.dong, "역삼동");
  assert.equal(parsed.kind, "lot");
  assert.equal(parsed.lot_number?.main, "123");
  assert.equal(parsed.lot_number?.sub, "45");
});
