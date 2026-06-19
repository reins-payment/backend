# Reins — Backend (Sponsor API + HTTP 402 + Agent Runner)

The off-chain half of Reins. It lets an AI agent pay for an API **without holding
gas**: the agent builds a `reins::mandate::spend` call, the backend **sponsor**
pays gas and signs, the agent signs and submits, and a paid endpoint unlocks once
it sees a valid on-chain `PaymentReceipt`.

Part of the Reins polyrepo: `reins-contracts` (Move), **`reins-backend`** (this), `reins-frontend` (UI).

## Endpoints
- `GET /health` — config + derived sponsor/agent addresses.
- `POST /sponsor` — body `{ txKindBytes, sender }`. Validates the PTB targets
  **only** `reins::mandate::spend`, then returns `{ txBytesB64, sponsorSignature, sponsor }`.
  The sponsor key never leaves the server.
- `GET /paid` — returns **402 Payment Required** with no receipt; with
  `?receipt=<txDigest>` it verifies the on-chain receipt (event type, merchant,
  amount ≥ price) and returns premium data.
- `POST /agent/run` — runs the whole loop end to end and returns a step timeline
  plus the tx digest and explorer link. Used by the frontend "Run Agent" button.

## Run
```bash
pnpm install
cp .env.example .env   # then fill secrets + MANDATE_ID + MERCHANT_ADDRESS
pnpm typecheck
pnpm start             # http://localhost:8787
pnpm agent             # run the agent loop from the CLI
```

## Environment
See `.env.example`. `REINS_PACKAGE_ID` and `USDC_COIN_TYPE` are public on-chain
values. `REINS_SPONSOR_KEY` and `AGENT_KEY` are **server-only secrets** (bech32
`suiprivkey1...`) and must never be sent to the browser. `MANDATE_ID` and
`MERCHANT_ADDRESS` come from creating the demo mandate.

## Why sponsored (not gasless)
`spend` writes the shared `Mandate` object, so it cannot use Sui's gasless
stablecoin transfer path. Instead the agent is gasless from a UX standpoint via a
**scoped sponsor**: the sponsor only ever signs gas for `reins::mandate::spend`,
so a leaked agent key still cannot drain the sponsor on arbitrary transactions.
