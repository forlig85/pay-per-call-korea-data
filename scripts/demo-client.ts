/**
 * Pays for the three Korea data endpoints with testnet USDC, end to end.
 *
 *   PAYER_SECRET=S... npm run demo
 *
 * The agent side of x402 in ~30 lines: register the Stellar exact scheme with the payer's
 * signer, wrap fetch, and let the 402 challenge do the rest. Prints the Stellar transaction
 * hash of every settlement.
 */

import "dotenv/config";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";

const BASE = process.env.API_BASE_URL ?? "http://127.0.0.1:8080";
const NETWORK = (process.env.STELLAR_NETWORK ?? "stellar:testnet") as `${string}:${string}`;
const PAYER_SECRET = process.env.PAYER_SECRET;

const CALLS = [
  "/v1/business-days?operation=add&date=2026-12-24&days=5",
  "/v1/withholding?amount=1100000&type=business&vat=true",
  "/v1/address?q=" + encodeURIComponent("경기 용인시 수지구 포은대로 123 4층"),
];

async function main() {
  if (!PAYER_SECRET) {
    console.error(
      "PAYER_SECRET is missing. Run `npm run setup:testnet` first, fund the payer with testnet USDC\n" +
        "(faucet.circle.com → Stellar testnet), then run `npm run demo`.",
    );
    process.exit(1);
  }

  const signer = createEd25519Signer(PAYER_SECRET, NETWORK);
  const client = new x402Client().register("stellar:*", new ExactStellarScheme(signer));
  const payFetch = wrapFetchWithPayment(fetch, client);

  console.log(`payer ${signer.address}\napi   ${BASE}\n`);

  for (const path of CALLS) {
    process.stdout.write(`${path}\n  → `);
    const started = Date.now();
    const response = await payFetch(`${BASE}${path}`, { headers: { accept: "application/json" } });
    const elapsed = Date.now() - started;
    const paymentResponse = response.headers.get("payment-response") ?? response.headers.get("x-payment-response");
    const body = await response.json();

    if (!response.ok) {
      console.log(`HTTP ${response.status} — ${JSON.stringify(body).slice(0, 300)}`);
      continue;
    }

    const settled = paymentResponse
      ? JSON.parse(Buffer.from(paymentResponse, "base64").toString("utf8"))
      : undefined;

    console.log(`HTTP ${response.status} in ${elapsed} ms`);
    console.log(`  data: ${JSON.stringify(body.data).slice(0, 260)}`);
    if (settled?.transaction) {
      console.log(`  paid: ${settled.transaction}  (${settled.network})`);
      console.log(
        `  explorer: https://stellar.expert/explorer/${settled.network === "stellar:pubnet" ? "public" : "testnet"}/tx/${settled.transaction}`,
      );
    } else {
      console.log("  no settlement header (response may have been served without payment)");
    }
    console.log("");
  }

  const ledger = await fetch(`${BASE}/ledger`).then((r) => r.json());
  console.log(`ledger: ${ledger.count} settled call(s), ${ledger.total_atomic} atomic units total`);
}

main().catch((error) => {
  console.error("\ndemo failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
