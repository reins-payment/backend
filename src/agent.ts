import { config } from './config';
import {
  buildSpendKindBytes,
  sponsorSpend,
  executeWithAgent,
  verifyReceipt,
  keypairFromSecret,
} from './sui';

export interface TimelineStep {
  step: string;
  status: string;
  detail?: unknown;
}

export interface AgentRunResult {
  ok: boolean;
  digest?: string;
  explorer?: string;
  timeline: TimelineStep[];
  data?: unknown;
}

function explorerTx(digest: string): string {
  return `https://suiscan.xyz/testnet/tx/${digest}`;
}

export interface AgentRunOverrides {
  /** Override the env MANDATE_ID for this run (e.g. mandate created via UI). */
  mandateId?: string;
  /** Override the env MERCHANT_ADDRESS for this run. Must be in the mandate allowlist. */
  merchant?: string;
}

/**
 * Demonstrates the full agentic payment loop:
 *   1. hit the paid API -> 402 Payment Required
 *   2. build the spend PTB (agent holds no SUI for gas)
 *   3. backend sponsor pays gas and signs
 *   4. agent signs + submits the sponsored transaction
 *   5. retry the paid API with the on-chain receipt -> 200 OK
 *
 * `overrides.mandateId` / `overrides.merchant` let callers (typically the UI)
 * pass in a freshly-created mandate without restarting the backend.
 */
export async function runAgentFlow(overrides: AgentRunOverrides = {}): Promise<AgentRunResult> {
  const sponsorKey = config.REINS_SPONSOR_KEY;
  const agentKey = config.AGENT_KEY;
  const mandateId = overrides.mandateId ?? config.MANDATE_ID;
  const merchant = overrides.merchant ?? config.MERCHANT_ADDRESS;

  // Combined check so TypeScript narrows each value below.
  if (!sponsorKey || !agentKey || !mandateId || !merchant) {
    const missing: string[] = [];
    if (!sponsorKey) missing.push('REINS_SPONSOR_KEY (env)');
    if (!agentKey) missing.push('AGENT_KEY (env)');
    if (!mandateId) missing.push('mandateId (env MANDATE_ID or request body)');
    if (!merchant) missing.push('merchant (env MERCHANT_ADDRESS or request body)');
    throw new Error(`Missing required values: ${missing.join(', ')}`);
  }

  const agentAddress = keypairFromSecret(agentKey).toSuiAddress();
  const timeline: TimelineStep[] = [];

  timeline.push({
    step: 'GET /paid',
    status: '402 Payment Required',
    detail: { price: config.PRICE, currency: 'USDC' },
  });

  const kindBytesB64 = await buildSpendKindBytes({
    mandateId,
    amount: config.PRICE,
    merchant,
  });
  timeline.push({
    step: 'build spend PTB',
    status: 'ok',
    detail: { target: `${config.REINS_PACKAGE_ID}::mandate::spend`, amount: config.PRICE, merchant },
  });

  const sponsored = await sponsorSpend({ kindBytesB64, sender: agentAddress, sponsorSecret: sponsorKey });
  timeline.push({ step: 'POST /sponsor', status: 'ok', detail: { sponsor: sponsored.sponsor } });

  const { digest } = await executeWithAgent({
    txBytesB64: sponsored.txBytesB64,
    sponsorSignature: sponsored.sponsorSignature,
    agentSecret: agentKey,
  });
  timeline.push({ step: 'execute sponsored tx', status: 'success', detail: { digest } });

  const check = await verifyReceipt(digest);
  if (!check.ok) {
    timeline.push({ step: 'GET /paid?receipt', status: '402', detail: check.reason });
    return { ok: false, digest, explorer: explorerTx(digest), timeline };
  }

  timeline.push({ step: 'GET /paid?receipt', status: '200 OK', detail: check.receipt });
  return {
    ok: true,
    digest,
    explorer: explorerTx(digest),
    timeline,
    data: { title: 'Reins Premium Alpha', signal: 'demo payload unlocked by on-chain payment' },
  };
}

// CLI entry: `npm run agent`
const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  runAgentFlow()
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      process.exit(result.ok ? 0 : 1);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
