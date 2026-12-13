/**
 * Pay-per-call Korea data API on Stellar.
 *
 * Concept: an AI agent buys Korean market facts one call at a time with USDC, settled on Stellar
 * through x402. The seller is a Korean data operator ("Make A Rich"), the buyer is an autonomous
 * agent that has no account, no API key and no subscription.
 *
 *   GET /v1/business-days   영업일 계산        $0.005
 *   GET /v1/withholding     원천징수 계산/역산  $0.01
 *   GET /v1/address         한국 주소 정규화    $0.005
 *
 * Free: /health, /v1/meta, /ledger, /openapi.json, /demo (paywall demo page)
 */

import express from "express";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import type { SettleResultContext } from "@x402/core/server";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import type { AppConfig } from "./config.js";
import { createFacilitator, type FacilitatorBundle } from "./facilitator.js";
import { Ledger } from "./ledger.js";
import { parseDate } from "./lib/dates.js";
import { addBusinessDays, countBusinessDays, describeDay, nextBusinessDay } from "./lib/businessDays.js";
import { calcWithholding, reverseWithholding, type IncomeType } from "./lib/withholding.js";
import { parseAddress, SIDO } from "./lib/address.js";
import { DATASET_VERSION } from "./data/holidays.js";

export interface AppBundle {
  app: express.Express;
  ledger: Ledger;
  facilitator: FacilitatorBundle;
  resourceServer: x402ResourceServer;
}

const ENDPOINTS = [
  {
    path: "/v1/business-days",
    price: "businessDays",
    summary: "Korean business-day arithmetic (공휴일·대체공휴일 포함)",
    params: "operation=add|count|next|check, date=YYYY-MM-DD, days=N, to=YYYY-MM-DD",
  },
  {
    path: "/v1/withholding",
    price: "withholding",
    summary: "Korean withholding tax (사업소득 3.3% / 기타소득 8.8% / 이자·배당 15.4% / 일용근로) and reverse calculation",
    params: "amount=KRW, type=business|other|interest_dividend|daily_worker, vat=true|false, reverse=true, net=KRW",
  },
  {
    path: "/v1/address",
    price: "address",
    summary: "Korean postal address normalization (시도/시군구/도로명/건물번호/상세)",
    params: "q=주소 문자열",
  },
] as const;

function queryString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
}

function requireString(value: unknown, name: string): string {
  const v = queryString(value);
  if (!v || !v.trim()) throw new Error(`"${name}" is required`);
  return v.trim();
}

/** The HTTP request the x402 express middleware hands to the settle hook. */
interface SettlementTransport {
  request?: {
    path?: string;
    decodedPath?: string;
    routePattern?: string;
    adapter?: { getPath?: () => string; getUrl?: () => string };
  };
}

/**
 * Normalises anything that identifies the paid resource into a plain path: a full URL, a request
 * path, or a route pattern such as `"GET /v1/withholding"`. Returns undefined when the value
 * carries no path at all.
 */
function normalizeResourcePath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim();
  if (!raw) return undefined;
  const pattern = /^[A-Za-z]+\s+(\/\S*)$/.exec(raw); // "GET /v1/withholding"
  const candidate = pattern ? pattern[1] : raw;
  try {
    return new URL(candidate).pathname;
  } catch {
    /* not an absolute URL — treat it as a path */
  }
  if (!candidate.startsWith("/")) return undefined;
  return candidate.split("#")[0].split("?")[0];
}

/**
 * The path recorded in the ledger for a settled call.
 *
 * x402 v2 keeps the resource URL on `paymentPayload.resource`, not on `PaymentRequirements`, and
 * the settle hook's transport context carries the live Express request. Reading only
 * `requirements.resource` is why every entry used to be filed as `"unknown"`.
 */
export function settlementResourcePath(context: SettleResultContext): string {
  const request = (context.transportContext as SettlementTransport | undefined)?.request;
  const candidates = [
    request?.decodedPath,
    request?.path,
    request?.adapter?.getPath?.(),
    context.paymentPayload?.resource?.url,
    request?.adapter?.getUrl?.(),
    request?.routePattern,
  ];
  for (const candidate of candidates) {
    const path = normalizeResourcePath(candidate);
    if (path) return path;
  }
  return "unknown";
}

export function createApp(config: AppConfig): AppBundle {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "256kb" }));

  const ledger = new Ledger(config.ledgerPath);
  const facilitator = createFacilitator(config);

  const resourceServer = new x402ResourceServer(facilitator.client).register(
    config.network,
    new ExactStellarScheme(),
  );

  resourceServer.onAfterSettle(async (context: SettleResultContext) => {
    const { result, requirements } = context;
    if (!result?.transaction) return;
    const resource = settlementResourcePath(context);
    if (resource === "unknown") {
      console.warn("[ledger] settled call carries no resource path; recording it as unknown");
    }
    try {
      await ledger.record({
        resource,
        payer: result.payer ?? null,
        amount_atomic: String(result.amount ?? requirements.amount ?? "0"),
        asset: requirements.asset,
        network: requirements.network,
        tx: result.transaction,
      });
    } catch (error) {
      console.error("[ledger] failed to record settlement", error);
    }
  });

  /* ---------------------------------------------------------------- free */

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      service: "pay-per-call-korea-data",
      network: config.network,
      pay_to: config.payTo,
      facilitator: facilitator.signerAddress,
      ephemeral_keys: config.ephemeralKeys,
      uptime_s: Math.round(process.uptime()),
    });
  });

  app.get("/v1/meta", (_req, res) => {
    res.json({
      service: "Pay-per-call Korea Data",
      publisher: "Make A Rich",
      network: config.network,
      asset: { symbol: "USDC", contract: config.asset, decimals: 7 },
      pay_to: config.payTo,
      facilitator: {
        url: `${baseUrl(_req)}/facilitator`,
        self_hosted: true,
        signer: facilitator.signerAddress,
      },
      dataset_version: DATASET_VERSION,
      endpoints: ENDPOINTS.map((e) => ({ ...e, price: config.prices[e.price] })),
      notes: [
        "Prices are per successful call, quoted in the HTTP 402 challenge.",
        "No account, API key or subscription: the first request without X-PAYMENT returns the price.",
        "Every settled call is recorded in /ledger with its Stellar transaction hash.",
      ],
    });
  });

  app.get("/ledger", async (_req, res) => {
    res.json(await ledger.summary());
  });

  app.get("/openapi.json", (_req, res) => {
    res.json({
      openapi: "3.1.0",
      info: { title: "Pay-per-call Korea Data", version: "0.1.0", description: "x402-paid Korean market data for AI agents" },
      servers: [{ url: baseUrl(_req) }],
      "x-payment-info": {
        protocol: "x402",
        network: config.network,
        asset: config.asset,
        payTo: config.payTo,
        endpoints: ENDPOINTS.map((e) => ({ path: e.path, price: config.prices[e.price] })),
      },
      paths: Object.fromEntries(
        ENDPOINTS.map((e) => [
          e.path,
          {
            get: {
              summary: e.summary,
              parameters: [{ name: "query", in: "query", schema: { type: "string" }, example: e.params }],
              responses: {
                "200": { description: "Paid response" },
                "402": { description: "Payment required — x402 challenge with the price and the payTo account" },
              },
            },
          },
        ]),
      ),
    });
  });

  app.use("/facilitator", facilitator.router);

  app.get("/demo", async (_req, res) => {
    try {
      const html = await readFile(resolve(config.webDir, "index.html"), "utf8");
      res.type("html").send(html);
    } catch {
      res.status(404).json({ error: "demo page not found", webDir: resolve(config.webDir) });
    }
  });

  /* ------------------------------------------------------------- paywall */

  const accepts = (price: string) => [
    { scheme: "exact" as const, price, network: config.network, payTo: config.payTo },
  ];

  app.use(
    paymentMiddleware(
      {
        "GET /v1/business-days": {
          accepts: accepts(config.prices.businessDays),
          description: "Korean business days: add, count, next or check a date against Korean public holidays",
          mimeType: "application/json",
        },
        "GET /v1/withholding": {
          accepts: accepts(config.prices.withholding),
          description: "Korean withholding tax and reverse withholding (실수령 → 세전)",
          mimeType: "application/json",
        },
        "GET /v1/address": {
          accepts: accepts(config.prices.address),
          description: "Korean postal address normalization",
          mimeType: "application/json",
        },
      },
      resourceServer,
    ),
  );

  const paid = (resource: string, handler: (req: express.Request, res: express.Response) => unknown) => {
    return async (req: express.Request, res: express.Response) => {
      try {
        const body = handler(req, res);
        res.json({ resource, data: body, server_time: new Date().toISOString() });
      } catch (error) {
        res.status(400).json({ resource, error: error instanceof Error ? error.message : String(error) });
      }
    };
  };

  app.get(
    "/v1/business-days",
    paid("business-days", (req) => {
      const operation = queryString(req.query.operation) ?? "add";
      const dateInput = queryString(req.query.date);
      const start = dateInput ? parseDate(dateInput, "date") : undefined;
      const calendar = (queryString(req.query.calendar) as "kr" | "kr_sat_half" | "none" | undefined) ?? undefined;
      const options = { calendar };

      switch (operation) {
        case "add": {
          const days = Number(queryString(req.query.days) ?? "1");
          if (!Number.isInteger(days)) throw new Error('"days" must be an integer');
          return addBusinessDays(start ?? parseDate(new Date().toISOString().slice(0, 10)), days, options);
        }
        case "count": {
          const to = parseDate(requireString(req.query.to, "to"), "to");
          const from = start ?? parseDate(new Date().toISOString().slice(0, 10));
          return countBusinessDays(from, to, options);
        }
        case "next":
          return nextBusinessDay(start ?? parseDate(new Date().toISOString().slice(0, 10)), options);
        case "check":
          return describeDay(start ?? parseDate(new Date().toISOString().slice(0, 10)), options);
        default:
          throw new Error('"operation" must be add, count, next or check');
      }
    }),
  );

  app.get(
    "/v1/withholding",
    paid("withholding", (req) => {
      const type = (queryString(req.query.type) ?? "business") as IncomeType;
      const amountIncludesVat = ["true", "1", "yes"].includes(String(queryString(req.query.vat) ?? "false"));
      const expenseRate = queryString(req.query.expenseRate);
      if (["true", "1", "yes"].includes(String(queryString(req.query.reverse) ?? "false"))) {
        return reverseWithholding({
          netAmount: Number(requireString(req.query.net, "net")),
          incomeType: type,
          amountIncludesVat,
          expenseRate: expenseRate ? Number(expenseRate) : undefined,
        });
      }
      return calcWithholding({
        amount: Number(requireString(req.query.amount, "amount")),
        incomeType: type,
        amountIncludesVat,
        expenseRate: expenseRate ? Number(expenseRate) : undefined,
      });
    }),
  );

  app.get(
    "/v1/address",
    paid("address", (req) => {
      const q = requireString(req.query.q, "q");
      return { ...parseAddress(q), sido_table: SIDO.length };
    }),
  );

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found", hint: "See /v1/meta for the endpoint list." });
  });

  return { app, ledger, facilitator, resourceServer };
}

function baseUrl(req: express.Request): string {
  const proto = (req.headers["x-forwarded-proto"] as string) ?? req.protocol ?? "http";
  const host = (req.headers["x-forwarded-host"] as string) ?? req.get("host") ?? "localhost";
  return `${proto}://${host}`;
}
