import Fastify from 'fastify';
import cors from '@fastify/cors';
import { config, requireRuntime } from './config';
import { sponsorSpend, verifyReceipt, keypairFromSecret } from './sui';
import { assertOnlyMandateSpend } from './validation';
import { runAgentFlow } from './agent';

const app = Fastify({ logger: true });
await app.register(cors, { origin: config.CORS_ORIGIN });

function paymentRequiredBody() {
  return {
    error: 'Payment Required',
    status: 402,
    price: config.PRICE,
    currency: 'USDC',
    coinType: config.USDC_COIN_TYPE,
    merchant: config.MERCHANT_ADDRESS ?? null,
    instructions: 'Pay via reins::mandate::spend, then retry GET /paid?receipt=<txDigest>',
  };
}

function premiumData() {
  return {
    title: 'Reins Premium Alpha',
    generatedAt: new Date().toISOString(),
    signal: 'SUI momentum: bullish (demo payload unlocked by an on-chain payment)',
    luckyNumber: Math.floor(Math.random() * 1000),
  };
}

/** Derive an address from a secret, returning undefined if the key is missing/invalid. */
function safeAddress(secret?: string): string | undefined {
  if (!secret) return undefined;
  try {
    return keypairFromSecret(secret).toSuiAddress();
  } catch {
    return undefined;
  }
}

app.get('/health', async () => {
  const out: Record<string, unknown> = {
    ok: true,
    network: config.SUI_RPC_URL,
    packageId: config.REINS_PACKAGE_ID,
    price: config.PRICE,
  };
  const sponsorAddress = safeAddress(config.REINS_SPONSOR_KEY);
  if (sponsorAddress) out.sponsor = sponsorAddress;
  const agentAddress = safeAddress(config.AGENT_KEY);
  if (agentAddress) out.agent = agentAddress;
  if (config.MANDATE_ID) out.mandateId = config.MANDATE_ID;
  // Surface the default merchant so the UI can pre-fill the mandate form
  // without the user having to know/paste the allowlisted address.
  if (config.MERCHANT_ADDRESS) out.merchant = config.MERCHANT_ADDRESS;
  return out;
});

// Scoped sponsor endpoint: only signs gas for reins::mandate::spend.
app.post('/sponsor', async (req, reply) => {
  const body = req.body as { txKindBytes?: string; sender?: string } | undefined;
  if (!body?.txKindBytes || !body?.sender) {
    return reply.code(400).send({ error: 'txKindBytes and sender are required' });
  }
  const { sponsorKey } = requireRuntime();
  try {
    assertOnlyMandateSpend(body.txKindBytes);
  } catch (e) {
    return reply.code(403).send({ error: (e as Error).message });
  }
  const out = await sponsorSpend({
    kindBytesB64: body.txKindBytes,
    sender: body.sender,
    sponsorSecret: sponsorKey,
  });
  return out;
});

// Paid API: 402 until a valid on-chain receipt digest is presented.
app.get('/paid', async (req, reply) => {
  const receipt = (req.query as { receipt?: string }).receipt;
  if (!receipt) {
    return reply.code(402).send(paymentRequiredBody());
  }
  const check = await verifyReceipt(receipt);
  if (!check.ok) {
    return reply.code(402).send({ ...paymentRequiredBody(), reason: check.reason });
  }
  return { ok: true, data: premiumData(), receipt: check.receipt, digest: check.digest };
});

// One-click demo runner for the frontend.
//
// Optional body lets the UI hand in a freshly-created mandate without a server
// restart: `{ "mandateId": "0x...", "merchant": "0x..." }`. Both fall back to
// the env-configured values when absent.
app.post('/agent/run', async (req, reply) => {
  const body = (req.body ?? {}) as { mandateId?: unknown; merchant?: unknown };
  const overrides: { mandateId?: string; merchant?: string } = {};

  if (body.mandateId !== undefined) {
    if (typeof body.mandateId !== 'string' || !/^0x[0-9a-fA-F]+$/.test(body.mandateId)) {
      return reply.code(400).send({ error: 'mandateId must be a hex Sui object id (0x…)' });
    }
    overrides.mandateId = body.mandateId;
  }
  if (body.merchant !== undefined) {
    if (typeof body.merchant !== 'string' || !/^0x[0-9a-fA-F]+$/.test(body.merchant)) {
      return reply.code(400).send({ error: 'merchant must be a hex Sui address (0x…)' });
    }
    overrides.merchant = body.merchant;
  }

  try {
    return await runAgentFlow(overrides);
  } catch (e) {
    return reply.code(500).send({ error: (e as Error).message });
  }
});

app
  .listen({ port: config.PORT, host: '0.0.0.0' })
  .then(() => app.log.info(`Reins backend listening on http://localhost:${config.PORT}`))
  .catch((e) => {
    app.log.error(e);
    process.exit(1);
  });
