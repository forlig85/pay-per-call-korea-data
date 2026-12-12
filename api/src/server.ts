/** HTTP entry point. `npm run dev` (tsx) or `npm start` (compiled). */

import "dotenv/config";

import { loadConfig } from "./config.js";
import { createApp } from "./app.js";

const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.HOST ?? "0.0.0.0";

const config = loadConfig();
const { app, facilitator } = createApp(config);

const server = app.listen(PORT, HOST, () => {
  console.log(`[pay-per-call-korea-data] listening on http://${HOST}:${PORT}`);
  console.log(`  network     ${config.network}`);
  console.log(`  pay_to      ${config.payTo}${config.ephemeralKeys ? "  (throwaway — set PAY_TO)" : ""}`);
  console.log(`  facilitator ${facilitator.signerAddress}`);
  console.log(`  endpoints   /v1/business-days  /v1/withholding  /v1/address   (free: /v1/meta, /ledger, /demo)`);
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
