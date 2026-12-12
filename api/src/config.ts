/**
 * Runtime configuration for the pay-per-call Korea data API.
 * Everything that decides where money lands comes from the environment, so a reviewer
 * can clone the repo and point it at their own Stellar account.
 */

import { Keypair } from "@stellar/stellar-sdk";
import { USDC_TESTNET_ADDRESS, STELLAR_TESTNET_CAIP2, STELLAR_PUBNET_CAIP2 } from "@x402/stellar";

export type Network = typeof STELLAR_TESTNET_CAIP2 | typeof STELLAR_PUBNET_CAIP2;

export interface AppConfig {
  network: Network;
  /** Stellar account that receives the USDC payments (G...). */
  payTo: string;
  /** USDC contract address (SEP-41 token) used as the payment asset. */
  asset: string;
  /** Secret key of the facilitator account that verifies and settles payments. */
  facilitatorSecret: string;
  /** True when the keys were generated for this process only. */
  ephemeralKeys: boolean;
  prices: {
    businessDays: string;
    withholding: string;
    address: string;
  };
  ledgerPath: string;
  webDir: string;
}

export const PRICES = {
  businessDays: "$0.005",
  withholding: "$0.01",
  address: "$0.005",
} as const;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const network = (env.STELLAR_NETWORK as Network) ?? STELLAR_TESTNET_CAIP2;
  if (network !== STELLAR_TESTNET_CAIP2 && network !== STELLAR_PUBNET_CAIP2) {
    throw new Error(`STELLAR_NETWORK must be ${STELLAR_TESTNET_CAIP2} or ${STELLAR_PUBNET_CAIP2}`);
  }

  let ephemeralKeys = false;
  let payTo = env.PAY_TO ?? "";
  if (!payTo) {
    payTo = Keypair.random().publicKey();
    ephemeralKeys = true;
    console.warn(
      `[config] PAY_TO is not set — using a throwaway account ${payTo}. ` +
        "Set PAY_TO in .env to receive the payments yourself.",
    );
  }

  let facilitatorSecret = env.FACILITATOR_SECRET ?? "";
  if (!facilitatorSecret) {
    facilitatorSecret = Keypair.random().secret();
    ephemeralKeys = true;
    console.warn(
      "[config] FACILITATOR_SECRET is not set — the facilitator key is generated for this process only. " +
        "Payments can be verified but settlement needs a funded facilitator account.",
    );
  }

  const asset =
    network === STELLAR_TESTNET_CAIP2 ? USDC_TESTNET_ADDRESS : env.USDC_PUBNET_ADDRESS ?? "";

  return {
    network,
    payTo,
    asset,
    facilitatorSecret,
    ephemeralKeys,
    prices: {
      businessDays: env.PRICE_BUSINESS_DAYS ?? PRICES.businessDays,
      withholding: env.PRICE_WITHHOLDING ?? PRICES.withholding,
      address: env.PRICE_ADDRESS ?? PRICES.address,
    },
    ledgerPath: env.LEDGER_PATH ?? "data/ledger.json",
    webDir: env.WEB_DIR ?? "web",
  };
}
