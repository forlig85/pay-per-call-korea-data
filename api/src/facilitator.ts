/**
 * Self-hosted x402 facilitator for Stellar.
 *
 * The resource server does not depend on a third-party facilitator: this module registers the
 * Stellar `exact` scheme with an in-process facilitator, exposes the standard facilitator
 * endpoints (/facilitator/supported, /verify, /settle) so the flow can be inspected with curl,
 * and hands the resource server a direct in-process client.
 *
 * The facilitator only needs XLM on testnet to sponsor transaction fees
 * (https://friendbot.stellar.org gives it 10,000 XLM). It never custodies the USDC:
 * settlement moves USDC from payer to payTo through the SEP-41 token contract.
 */

import express from "express";
import { x402Facilitator } from "@x402/core/facilitator";
import type { FacilitatorClient } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements, SupportedResponse } from "@x402/core/types";
import { ExactStellarScheme } from "@x402/stellar/exact/facilitator";
import { createEd25519Signer, getHorizonClient, type FacilitatorStellarSigner } from "@x402/stellar";
import type { AppConfig } from "./config.js";

export interface FacilitatorBundle {
  facilitator: x402Facilitator;
  client: FacilitatorClient;
  signerAddress: string;
  router: express.Router;
}

export function createFacilitator(config: AppConfig): FacilitatorBundle {
  const signer: FacilitatorStellarSigner = createEd25519Signer(config.facilitatorSecret, config.network);
  const scheme = new ExactStellarScheme([signer]);

  const facilitator = new x402Facilitator().register(config.network, scheme);
  const signerAddress = signer.address;

  /** In-process client: no HTTP hop, no third-party account, no API key. */
  const client: FacilitatorClient = {
    verify: (payload: PaymentPayload, requirements: PaymentRequirements) => facilitator.verify(payload, requirements),
    settle: (payload: PaymentPayload, requirements: PaymentRequirements) => facilitator.settle(payload, requirements),
    getSupported: async (): Promise<SupportedResponse> => facilitator.getSupported() as SupportedResponse,
  };

  const router = express.Router();
  router.use(express.json({ limit: "1mb" }));

  router.get("/supported", (_req, res) => {
    res.json(facilitator.getSupported());
  });

  router.post("/verify", async (req, res) => {
    try {
      const { paymentPayload, paymentRequirements } = req.body ?? {};
      if (!paymentPayload || !paymentRequirements) {
        return res.status(400).json({ isValid: false, invalidReason: "missing_payload" });
      }
      const result = await facilitator.verify(paymentPayload, paymentRequirements);
      return res.json(result);
    } catch (error) {
      return res.status(500).json({
        isValid: false,
        invalidReason: "verify_error",
        invalidMessage: error instanceof Error ? error.message : String(error),
      });
    }
  });

  router.post("/settle", async (req, res) => {
    try {
      const { paymentPayload, paymentRequirements } = req.body ?? {};
      if (!paymentPayload || !paymentRequirements) {
        return res.status(400).json({ success: false, errorReason: "missing_payload", transaction: "", network: config.network });
      }
      const result = await facilitator.settle(paymentPayload, paymentRequirements);
      return res.json(result);
    } catch (error) {
      return res.status(500).json({
        success: false,
        errorReason: "settle_error",
        errorMessage: error instanceof Error ? error.message : String(error),
        transaction: "",
        network: config.network,
      });
    }
  });

  /** Is the facilitator account funded? Settlement fails without XLM for fees. */
  router.get("/health", async (_req, res) => {
    const horizon = getHorizonClient(config.network);
    try {
      const account = await horizon.loadAccount(signerAddress);
      const native = account.balances.find((b) => b.asset_type === "native");
      res.json({
        status: "ok",
        signer: signerAddress,
        network: config.network,
        xlm_balance: native ? native.balance : "0",
        sequence: account.sequenceNumber(),
      });
    } catch (error) {
      res.status(503).json({
        status: "unfunded_or_unreachable",
        signer: signerAddress,
        network: config.network,
        hint: "Fund the facilitator account with friendbot: https://friendbot.stellar.org/?addr=" + signerAddress,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  return { facilitator, client, signerAddress, router };
}
