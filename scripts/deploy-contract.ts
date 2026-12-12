/**
 * Deploys RevenueLedger to Stellar testnet and initialises it.
 *
 *   npm run deploy:contract
 *
 * Needs: a funded admin account with XLM (.env PAY_TO_SECRET, created by setup-testnet) and the
 * compiled contract (npm run build:contract, or `stellar contract build`).
 *
 * Prints the contract id and the initialisation transaction hash, and stores CONTRACT_ID in .env.
 */

import "dotenv/config";
import { readFile, appendFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import {
  Address,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  hash,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";

const RPC_URL = process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
const NETWORK_PASSPHRASE = Networks.TESTNET;
const WASM_PATH =
  process.env.WASM_PATH ?? "contracts/ledger/target/wasm32v1-none/release/revenue_ledger.wasm";
const USDC_TESTNET = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

const server = new rpc.Server(RPC_URL, { allowHttp: false });

function splitSpec(): { recipient: string; bps: number }[] {
  const raw = process.env.SPLIT ?? `${process.env.PAY_TO ?? ""}:10000`;
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [recipient, bps] = part.split(":");
      return { recipient: recipient.trim(), bps: Number(bps) };
    });
}

async function submitAndWait(signed: ReturnType<TransactionBuilder["build"]>) {
  const sent = await server.sendTransaction(signed);
  if (sent.status === "ERROR") {
    throw new Error(`submit failed: ${JSON.stringify(sent.errorResult ?? sent.status)}`);
  }
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const result = await server.getTransaction(sent.hash);
    if (result.status === "SUCCESS") return { ...result, hash: sent.hash } as typeof result & { hash: string };
    if (result.status === "FAILED") throw new Error(`transaction failed: ${sent.hash}`);
  }
  throw new Error(`timed out waiting for ${sent.hash}`);
}

function contractIdFromResult(result: Awaited<ReturnType<typeof submitAndWait>>): string | null {
  const candidate = (result as unknown as { returnValue?: xdr.ScVal }).returnValue;
  if (candidate) {
    try {
      return Address.fromScVal(candidate).toString();
    } catch {
      /* not an address */
    }
  }
  const metaXdr = (result as unknown as { resultMetaXdr?: string }).resultMetaXdr;
  if (!metaXdr) return null;
  try {
    const meta = xdr.TransactionMeta.fromXDR(metaXdr, "base64");
    const v3 = meta.v3();
    const returned = v3.sorobanMeta()?.returnValue();
    if (returned) return Address.fromScVal(returned).toString();
  } catch {
    /* fall through */
  }
  return null;
}

async function main() {
  const secret = process.env.PAY_TO_SECRET ?? process.env.ADMIN_SECRET;
  if (!secret) throw new Error("PAY_TO_SECRET (or ADMIN_SECRET) is missing — run npm run setup:testnet first");
  if (!existsSync(WASM_PATH)) {
    throw new Error(`contract wasm not found at ${WASM_PATH} — build it first (see README)`);
  }

  const admin = Keypair.fromSecret(secret);
  const wasm = await readFile(WASM_PATH);
  console.log(`admin     ${admin.publicKey()}`);
  console.log(`wasm      ${WASM_PATH} (${wasm.length} bytes)`);
  console.log(`rpc       ${RPC_URL}\n`);

  const existing = process.env.CONTRACT_ID;
  let contractId: string | undefined = existing;

  // 1. upload the wasm (skipped when CONTRACT_ID is already set)
  let account = await server.getAccount(admin.publicKey());
  let tx = new TransactionBuilder(account, { fee: String(Number(BASE_FEE) * 100), networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(Operation.uploadContractWasm({ wasm }))
    .setTimeout(180)
    .build();
  if (!contractId) {
    tx = await server.prepareTransaction(tx);
    tx.sign(admin);
    console.log("uploading wasm…");
    await submitAndWait(tx);
    const wasmHash = hash(wasm);
    console.log(`  wasm hash ${wasmHash.toString("hex")}`);

    // 2. create the contract instance
    account = await server.getAccount(admin.publicKey());
    let deployTx = new TransactionBuilder(account, { fee: String(Number(BASE_FEE) * 100), networkPassphrase: NETWORK_PASSPHRASE })
      .addOperation(
        Operation.createCustomContract({
          address: new Address(admin.publicKey()),
          wasmHash,
          salt: randomBytes(32),
        }),
      )
      .setTimeout(180)
      .build();
    deployTx = await server.prepareTransaction(deployTx);
    deployTx.sign(admin);
    console.log("deploying contract…");
    const deployResult = await submitAndWait(deployTx);
    contractId = contractIdFromResult(deployResult) ?? undefined;
    if (!contractId) throw new Error("deployment succeeded but the contract id could not be read from the result");
    console.log(`  contract id ${contractId}`);
  } else {
    console.log(`reusing deployed contract ${contractId}`);
  }

  // 3. initialise: admin, asset (USDC), revenue split
  const splits = splitSpec();
  const args = [
    new Address(admin.publicKey()).toScVal(),
    new Address(process.env.USDC_CONTRACT ?? USDC_TESTNET).toScVal(),
    xdr.ScVal.scvVec(
      splits.map((split) =>
        // ScVal map entries must be sorted by key: "bps" < "recipient"
        xdr.ScVal.scvMap([
          new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("bps"), val: xdr.ScVal.scvU32(split.bps) }),
          new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("recipient"), val: new Address(split.recipient).toScVal() }),
        ]),
      ),
    ),
  ];

  account = await server.getAccount(admin.publicKey());
  let initTx = new TransactionBuilder(account, { fee: String(Number(BASE_FEE) * 100), networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract: contractId, function: "initialize", args }))
    .setTimeout(180)
    .build();
  initTx = await server.prepareTransaction(initTx);
  initTx.sign(admin);
  console.log("initialising…");
  const initResult = await submitAndWait(initTx);
  const initHash = initResult.hash;

  // 4. record it in .env
  const env = await readFile(".env", "utf8").catch(() => "");
  const withoutOld = env
    .split("\n")
    .filter((line) => !line.startsWith("CONTRACT_ID=") && !line.startsWith("CONTRACT_DEPLOY_TX="))
    .join("\n")
    .trimEnd();
  await writeFile(".env", `${withoutOld}\nCONTRACT_ID=${contractId}\nCONTRACT_DEPLOY_TX=${initHash}\n`, "utf8");

  console.log(`
done
  contract    ${contractId}
  init tx     ${initHash}
  explorer    https://stellar.expert/explorer/testnet/contract/${contractId}
  .env        CONTRACT_ID updated
`);
}

main().catch((error) => {
  console.error("\ndeploy failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
