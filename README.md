# Pay-per-call Korea Data — x402 on Stellar

**An AI agent buys Korean market facts one call at a time in USDC, settled on Stellar.**
No account, no API key, no subscription. The `402 Payment Required` response *is* the price list.

Built for **Stellar Hacks: Full Orbit** (DoraHacks, submissions 2026-12-15 → 2026-12-30) by
**Make A Rich**.

| What | Where |
|---|---|
| RevenueLedger contract (testnet, live) | [`CBASBFFIKRDB76GME6K2OOZRAPSELHIVS627EH2QMXSYTWKSSKGTI6KF`](https://stellar.expert/explorer/testnet/contract/CBASBFFIKRDB76GME6K2OOZRAPSELHIVS627EH2QMXSYTWKSSKGTI6KF) |
| Initialisation tx | [`90c79cfa…c888`](https://stellar.expert/explorer/testnet/tx/90c79cfa6bb1b769f49b94675de8e08c29fb2422b7c96ce40f91b6247358c888) |
| Wasm hash | `3b08063c7e4b36aa88f8b15b4c30e6c964b4bb9535b0b5103b60b34ea572aa62` |
| Contract size | 29,481 bytes (`wasm32v1-none`, soroban-sdk 30) — build artifact kept at `contracts/ledger/artifacts/revenue_ledger.wasm` |

---

## 1. The problem

Agents are starting to do real work that requires **small, local, boring facts**:

- "This invoice is 1,100,000 KRW with VAT — how much is withheld at 3.3% and what is paid out?"
- "The freelancer must receive exactly 967,000 KRW — what do I put on the invoice?"
- "Ship by the 5th business day after Christmas Eve — what date is that in Korea?"
- "Split this address into 시/도, 시/군/구, road and building number."

A Korean accountant answers these in seconds. An LLM guesses, and guesses wrong on the 10-won
rounding rule, on 설날 substitute holidays, on whether VAT is inside the withholding base.
Korean agencies, processors and marketplaces run thousands of these calculations a day, and the
agents that touch them have no way to pay for a correct answer per call.

Stellar is the right rail for that in 2026: **x402 payments settled on Stellar mainnet**, USDC as
the unit, sub-cent prices, and a Soroban contract that can hold the accounting.

## 2. What we built

```
agent ──GET /v1/withholding?amount=1100000&type=business&vat=true──▶ API
      ◀──────────── 402 + PAYMENT-REQUIRED (stellar:testnet, 0.01 USDC, payTo G…) ────────
agent signs a Soroban authorization entry for a USDC transfer        (client side, no XLM needed)
      ──GET … + PAYMENT-SIGNATURE──▶ API ──verify/settle──▶ self-hosted facilitator ──▶ Stellar
      ◀──────────── 200 + data + PAYMENT-RESPONSE (tx hash) ────────────────────────────────
                                              │
                                              └─ onAfterSettle → local ledger → RevenueLedger contract
```

Three paid endpoints, priced per call:

| Endpoint | Price | What it sells |
|---|---|---|
| `GET /v1/business-days` | $0.005 | 영업일 add / count / next / check with Korean public holidays 2023–2027 (substitute, temporary, election days) |
| `GET /v1/withholding` | $0.01 | 원천징수 계산 and 역산: 사업소득 3.3%, 기타소득 8.8% (adjustable 필요경비), 이자·배당 15.4%, 일용근로 2.7%, VAT 10% on the supply value, 10원 미만 절사 |
| `GET /v1/address` | $0.005 | Korean postal address normalization (시도 / 시군구 / 도로명 / 건물번호 / 상세, road and lot addresses) |

Free: `/health`, `/v1/meta`, `/ledger`, `/openapi.json`, `/facilitator/*`, `/demo`.

### The part that is not just a paywall

**Self-hosted x402 facilitator.** The resource server does not call a third-party facilitator.
`api/src/facilitator.ts` registers the Stellar `exact` scheme in-process, exposes the standard
`/facilitator/{supported,verify,settle}` endpoints, and settles through its own funded testnet
account. Anyone can clone the repo and run the whole payment loop without an account anywhere.

**On-chain revenue accounting.** A settled payment proves money moved; it does not say what was
sold or how it is split. `contracts/ledger` (Rust, Soroban) records one entry per settled call
(`payer`, `resource`, `amount`, `ledger`), keeps totals, and distributes revenue by basis points:

```rust
initialize(admin, token, splits)   // e.g. 7000 bps operator + 3000 bps data partner
record(operator, payer, resource, amount) -> u32     // one per settled API call
totals() -> (u32, i128)
distribution(amount) -> Vec<(Address, i128)>         // 70/30 with the remainder on the last share
withdraw(admin, amount) -> Vec<(Address, i128)>      // USDC out to the recipients
```

Deployed and initialised on testnet — `totals()` reads `[9, "600000"]` and `splits()` reads
`[{bps: 10000, recipient: GCEEDAT4…}]`. **The loop is closed:** `npm run record:onchain` replayed
`data/ledger.json` into `record()` and all nine settled calls are on chain (`get_call(1..9)` returns
`business_days` / `withholding` / `address` with the payer and amount; ledgers 6,221,008–6,221,016).
The local ledger files each call under the path that was actually paid for
(`/v1/withholding`, …), which is what `/v1/meta` and `/ledger` promise.

## 3. Quick start

```bash
npm ci
npm run build          # TypeScript → dist/
npm test               # 11 tests: 402 challenge, prices, asset, facilitator kind, address parsing, ledger resource path

npm run setup:testnet  # 3 funded testnet accounts + USDC trustlines → .env (chmod 600)
npm run dev            # API on http://127.0.0.1:8080 ; open /demo

# get testnet USDC for the payer (faucet.circle.com → Stellar testnet)
npm run demo           # pays for all three endpoints, prints each settlement tx hash
```

Contract (needs Rust 1.91+ and the `wasm32v1-none` target; `stellar-cli 30+` in the official path):

```bash
npm run build:contract    # cargo build --target wasm32v1-none --release  (STELLAR_CLI_VERSION=30.0.0)
npm run test:contract     # 7 unit tests with soroban-sdk testutils
npm run deploy:contract   # uploads wasm, creates the contract, initialises the split
npm run record:onchain    # mirrors settled calls from data/ledger.json into the contract
```

## 4. What is verified, and what is not

Verified on 2026-12-13 (testnet, this repo):

- `POST /v1/...` without payment returns `402` with a `PAYMENT-REQUIRED` header containing
  `x402Version: 2`, `scheme: exact`, `network: stellar:testnet`,
  `asset: CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (USDC SAC),
  `amount: "50000"` ($0.005 at 7 decimals), `maxTimeoutSeconds: 300`, `extra.areFeesSponsored: true`.
- `/facilitator/supported` advertises `stellar:testnet` + `exact` and the facilitator's signer.
- The contract wasm builds and **deploys and initialises on testnet** (contract id and tx above).
- `totals()` / `splits()` read back correctly from the deployed contract.
- All banking-grade arithmetic is unit-tested (withholding incl. VAT and rounding, reverse
  calculation, business days across Christmas/New Year, address parsing).
- **The paid loop runs end to end with real testnet USDC.** `npm run demo` bought all three
  endpoints; the in-process facilitator settled each call on Stellar and the API returned the
  data together with a `PAYMENT-RESPONSE` hash. Each one is a `transfer` of the USDC SAC,
  successful on testnet:

  | Call | Price | Settlement tx | Ledger |
  |---|---|---|---|
  | `GET /v1/business-days` | 0.005 USDC | [`813f17d…3ca34`](https://stellar.expert/explorer/testnet/tx/813f17d359dd26c62a468fd75462237ac47a094500c19e3b3c2f3b1e0337ca34) | 6,219,185 |
  | `GET /v1/withholding` | 0.01 USDC | [`5879885…1455fe`](https://stellar.expert/explorer/testnet/tx/5879885265ad256c5206f383e53c4ca27112234e8f8fb20268cd43b3311455fe) | 6,219,186 |
  | `GET /v1/address` | 0.005 USDC | [`ab5c48d…c24342`](https://stellar.expert/explorer/testnet/tx/ab5c48d3725e6aadebf0b6f603170d8772c0150b70df88818f37720178c24342) | 6,219,187 |

  The payer (`GBHK4UB2…JWNV`) authorizes the USDC transfer with a Soroban authorization entry and
  never touches the transaction envelope; the facilitator's account (`GA3MGUHT…QEBQ`)
  submits it and pays the network fee (0.0011634 XLM per call).
- **`/ledger` names what was sold.** A settled call is recorded under its request path, not a
  placeholder: a second `npm run demo` on 2026-12-13 (txs `b461ead6…9df2`, `97dea023…6c08`,
  `fa6aaec6…fd95c`) returned `by_resource: {"/v1/business-days": …, "/v1/withholding": …,
  "/v1/address": …}`. The path comes from the live HTTP request (or `paymentPayload.resource.url`),
  because x402 v2 keeps the resource URL on the payload and not on `PaymentRequirements`.
- **The revenue ledger contract holds the same nine calls.** `record:onchain` wrote them with the
  admin key; a simulated read of the deployed contract returns `totals() = [9, "600000"]` and a
  `CallRecord { payer, resource: "withholding" | "business_days" | "address", amount, ledger }`
  for each index 1–9.
- **CI is green on GitHub Actions** — [`ci` run 49043407584](https://github.com/forlig85/pay-per-call-korea-data/actions/runs/49043407584)
  (2026-12-13): *API build + tests* 19s, *Soroban contract build + tests* 1m38s. That run is also
  how the contract's 7 unit tests were executed: the local sandbox hit its memory ceiling building
  `stellar-xdr` for the host target (`rustc-LLVM ERROR: out of memory`), while the wasm build works
  in both places.

## 5. Repository map

```
api/src/server.ts        HTTP entry (dotenv, listen, graceful shutdown)
api/src/app.ts           routes, paywall wiring, free endpoints, ledger hook
api/src/facilitator.ts   self-hosted x402 facilitator (supported/verify/settle/health)
api/src/config.ts        env config; throwaway keys when nothing is set
api/src/ledger.ts        JSON settlement ledger (tx hash, payer, amount, explorer link)
api/src/lib/             withholding.ts · businessDays.ts · address.ts · dates.ts
api/src/data/holidays.ts 2023–2027 Korean holidays (dataset 2026-12-12)
contracts/ledger/        Soroban RevenueLedger (Rust, 7 tests)
web/index.html           /demo — reads the live 402 challenge in a browser
scripts/                 setup-testnet · demo-client · deploy-contract · record-onchain
test/server.test.ts      11 tests, no funds needed
.github/workflows/ci.yml API build+tests and contract build+tests
```

## 6. Why this wins on the judging rubric

| Criterion (weight) | Evidence |
|---|---|
| **Working product (30)** | Clone → `npm ci && npm run build && npm test` passes; `npm run dev` serves a 402 an agent can pay; the facilitator is in the repo, not a rented endpoint; the contract is deployed and readable on testnet. |
| **Innovation (25)** | Two things the field has not combined: a *self-hosted* Stellar facilitator (no third-party account), and an on-chain revenue ledger that splits pay-per-call income by bps. Korean local data as the product is a moat a global team cannot copy in a weekend. |
| **Market potential (25)** | Every Korean agency/processor invoice calculation, every cross-border agent touching KRW, every logistics bot counting Korean holidays. Sub-cent prices with 7-decimal USDC make the unit economics work; the same wrapper resells on MCPize (x402 on Base) with the same tools. |
| **Code quality (20)** | Typed end-to-end, 11 API tests + 7 contract tests, no secrets in the repo, `.env` gitignored, honest limits documented, CI on every push. |

## 7. Submission checklist (DoraHacks, opens 2026-12-15 01:00 KST, closes 2026-12-30 05:00 KST)

- [x] Public repo with README and "how to run" (this file)
- [x] Stellar testnet contract id + transaction hashes
- [x] Execute `npm run demo` with testnet USDC and paste three settlement hashes into §4
- [x] CI green on the first push (API + contract jobs)
- [ ] Optional 3-minute screen recording (not required by the rules — no AI-video risk)
- [ ] Push the repo under the Make A Rich brand, then submit on DoraHacks
- [ ] After winning: Didit identity check + W-8BEN within 14 days (XLM payout; exchange deposits need a memo)

## 8. Security and privacy

- Testnet keys only in `.env` (chmod 600, gitignored). Nothing in this repo can move real funds.
- The API stores no personal data: it receives a query, returns a calculation, and records only the
  Stellar tx hash, payer address and amount.
- No client data is sent to any third party — the facilitator and the data are both in-process.
- Brand only: no personal names, employers or contact details anywhere in the repo.

## License

MIT © Make A Rich

---

### 한국어 요약

Stellar 위에서 x402로 호출당 USDC를 받는 **한국 시장 데이터 API**입니다. 에이전트가 402 응답을
받고 USDC 결제 서명을 붙여 다시 호출하면, 서버가 직접 운영하는 facilitator가 Stellar에서 정산하고
데이터를 돌려줍니다. 파는 것은 세 가지입니다 — **영업일 계산(공휴일 2023~2027)**, **원천징수
계산/역산(3.3%·8.8%·15.4%·일용근로, VAT, 10원 절사)**, **한국 주소 정규화**.

테스트넷에 `RevenueLedger` 컨트랙트를 배포·초기화해 두었고(`CBASBFFI…I6KF`), 정산된 호출을
온체인에 기록하고 수익을 bps로 분배합니다. `npm test` 11개가 통과하며, 402 응답에는
`stellar:testnet`·USDC 계약주소·금액·payTo가 실제 값으로 실려 나옵니다. `npm run demo`로 세 엔드포인트를
테스트넷 USDC로 실제 구매해 정산 3건을 받았습니다(§4 표) — 결제자가 Soroban 인증 항목에 서명하면
facilitator가 트랜잭션을 제출하고 수수료를 대신 냅니다. `npm run record:onchain`까지 실행해 정산 9건을
컨트랙트에 기록했습니다(`totals() = [9, 600000]`, `get_call(1..9)`에 `business_days`·`withholding`·
`address`). GitHub Actions의 `ci`도 두 잡 모두 통과했습니다(API 19초, Soroban 컨트랙트 빌드·테스트 1분 38초).
