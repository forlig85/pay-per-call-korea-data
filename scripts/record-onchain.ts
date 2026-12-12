/**
 * Mirrors settled calls from the local ledger into the on-chain RevenueLedger contract.
 *
 *   npm run record:onchain            # records every settled call that is not on chain yet
 *   npm run record:onchain -- --dry-run
 *
 * The local ledger (data/ledger.json) is written by the API when a payment settles.
 * This script is the bridge that makes the revenue auditable on Stellar: one `record` call
 * per settled API call, signed by the operator account.
 */

import "dotenv/config";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { Address, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder, rpc, xdr, nativeToScVal } from "@stellar/stellar-sdk";

interface LedgerEntry {
  id: string;
  ts: string;
  resource: string;
  payer: string | null;
  amount_atomic: string;
  tx: string;
  onchain_index?: number;
}

const RPC_URL = process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
const LEDGER_PATH = process.env.LEDGER_PATH ?? "data/ledger.json";
const dryRun = process.argv.includes("--dry-run");

const server = new rpc.Server(RPC_URL, { allowHttp: false });

/** Contract `resource` parameter is a Symbol: letters, digits and underscore, max 32 chars. */
function resourceSymbol(resource: string): string {
  const cleaned = resource.replace(/^\/v1\//, "").replace(/[^A-Za-z0-9_]/g, "_").slice(0, 32);
  return cleaned || "unknown";
}

async function main() {
  const contractId = process.env.CONTRACT_ID;
  const secret = process.env.PAY_TO_SECRET;
  if (!contractId) throw new Error("CONTRACT_ID is missing — run npm run deploy:contract first");
  if (!secret) throw new Error("PAY_TO_SECRET is missing — run npm run setup:testnet first");
  if (!existsSync(LEDGER_PATH)) throw new Error(`no local ledger at ${LEDGER_PATH}: no call has settled yet`);

  const entries = JSON.parse(await readFile(LEDGER_PATH, "utf8")) as LedgerEntry[];
  const pending = entries.filter((entry) => entry.onchain_index === undefined && entry.payer);
  console.log(`${entries.length} settled call(s) in the local ledger, ${pending.length} not on chain yet`);
  if (pending.length === 0 || dryRun) {
    for (const entry of pending) {
      console.log(`  would record ${entry.resource} ${entry.amount_atomic} from ${entry.payer}`);
    }
    return;
  }

  const operator = Keypair.fromSecret(secret);
  for (const entry of pending) {
    const account = await server.getAccount(operator.publicKey());
    const args = [
      new Address(operator.publicKey()).toScVal(),
      new Address(entry.payer as string).toScVal(),
      nativeToScVal(resourceSymbol(entry.resource), { type: "symbol" }),
      nativeToScVal(BigInt(entry.amount_atomic), { type: "i128" }),
    ];
    let tx = new TransactionBuilder(account, {
      fee: String(Number(BASE_FEE) * 100),
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.invokeContractFunction({ contract: contractId, function: "record", args }))
      .setTimeout(120)
      .build();
    tx = await server.prepareTransaction(tx);
    tx.sign(operator);
    const sent = await server.sendTransaction(tx);

    let index: number | undefined;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const result = await server.getTransaction(sent.hash);
      if (result.status === "SUCCESS") {
        index = u32FromReturn((result as unknown as { returnValue?: unknown }).returnValue);
        break;
      }
      if (result.status === "FAILED") throw new Error(`record failed for ${entry.id}`);
    }
    if (index === undefined) throw new Error(`timed out recording ${entry.id}`);
    entry.onchain_index = index;
    console.log(`  recorded ${entry.resource} as call #${index} · tx ${sent.hash}`);
  }

  await writeFile(LEDGER_PATH, JSON.stringify(entries, null, 2), "utf8");
  console.log("local ledger updated with on-chain indexes");
}

/** The contract returns the record index as u32; RPC hands it back as ScVal or base64 XDR. */
function u32FromReturn(value: unknown): number | undefined {
  let scv: xdr.ScVal | undefined;
  if (value instanceof xdr.ScVal) scv = value;
  else if (typeof value === "string") {
    try {
      scv = xdr.ScVal.fromXDR(value, "base64");
    } catch {
      return undefined;
    }
  }
  if (!scv) return undefined;
  try {
    return scv.u32();
  } catch {
    try {
      return Number(scv.value());
    } catch {
      return undefined;
    }
  }
}

main().catch((error) => {
  console.error("\nrecord failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
