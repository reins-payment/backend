/**
 * Create a demo Mandate from the CLI so the agent/`/paid` flow has something
 * to spend. Uses USER_KEY (mandate owner) or falls back to REINS_SPONSOR_KEY.
 *
 * Usage:
 *   pnpm seed-mandate
 *   pnpm seed-mandate -- --cap 1 --per-call 0.1 --hours 1
 *
 * Reads from .env:
 *   REINS_PACKAGE_ID, USDC_COIN_TYPE, AGENT_KEY (for agent address),
 *   MERCHANT_ADDRESS, USER_KEY|REINS_SPONSOR_KEY (signer/owner)
 *
 * Prints the new MANDATE_ID; copy it back into .env for the agent flow.
 */
import 'dotenv/config';
import { SuiClient, getFullnodeUrl } from '@mysten/sui/client';
import { Transaction, coinWithBalance } from '@mysten/sui/transactions';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';

const SUI_CLOCK_ID = '0x6';
const USDC_DECIMALS = 6;

function arg(name: string): string | undefined {
  const idx = process.argv.findIndex((a) => a === `--${name}`);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

function parseUsdc(value: string): bigint {
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error(`invalid amount: ${value}`);
  const [whole, frac = ''] = value.split('.');
  if (frac.length > USDC_DECIMALS) throw new Error(`max ${USDC_DECIMALS} decimals`);
  const padded = (frac + '0'.repeat(USDC_DECIMALS)).slice(0, USDC_DECIMALS);
  return BigInt(whole) * 10n ** BigInt(USDC_DECIMALS) + BigInt(padded || '0');
}

async function main() {
  const env = {
    rpc: process.env.SUI_RPC_URL ?? getFullnodeUrl('testnet'),
    packageId: process.env.REINS_PACKAGE_ID,
    usdcType: process.env.USDC_COIN_TYPE,
    agentKey: process.env.AGENT_KEY,
    merchant: process.env.MERCHANT_ADDRESS,
    userKey: process.env.USER_KEY ?? process.env.REINS_SPONSOR_KEY,
  };
  const missing = Object.entries(env)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) {
    console.error(`Missing env: ${missing.join(', ')}`);
    process.exit(2);
  }

  const capTotal = parseUsdc(arg('cap') ?? '1');
  const perCallCap = parseUsdc(arg('per-call') ?? '0.1');
  const funding = parseUsdc(arg('funding') ?? arg('cap') ?? '1');
  const hours = Number(arg('hours') ?? '1');
  if (perCallCap > capTotal) throw new Error('per-call > cap_total');
  if (funding < capTotal) throw new Error('funding < cap_total');
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('--hours must be > 0');

  const client = new SuiClient({ url: env.rpc as string });
  const owner = Ed25519Keypair.fromSecretKey(env.userKey as string);
  const ownerAddr = owner.toSuiAddress();
  const agent = Ed25519Keypair.fromSecretKey(env.agentKey as string);
  const agentAddr = agent.toSuiAddress();

  // Fail fast if the owner has no USDC to fund the mandate.
  const coins = await client.getCoins({ owner: ownerAddr, coinType: env.usdcType as string });
  const total = coins.data.reduce((sum, c) => sum + BigInt(c.balance), 0n);
  if (total < funding) {
    console.error(
      `Owner ${ownerAddr} has ${total} base units of USDC, need ${funding}. Run \`pnpm mint -- --to ${ownerAddr} --amount <usdc>\` first.`,
    );
    process.exit(2);
  }

  const expiryMs = BigInt(Date.now()) + BigInt(Math.round(hours * 3600 * 1000));

  const tx = new Transaction();
  const payment = coinWithBalance({ balance: funding, type: env.usdcType as string });
  tx.moveCall({
    target: `${env.packageId}::mandate::create_and_fund`,
    typeArguments: [env.usdcType as string],
    arguments: [
      tx.pure.address(agentAddr),
      tx.pure.vector('address', [env.merchant as string]),
      tx.pure.u64(capTotal),
      tx.pure.u64(perCallCap),
      tx.pure.u64(expiryMs),
      payment,
      tx.object(SUI_CLOCK_ID),
    ],
  });

  console.log(`Owner:    ${ownerAddr}`);
  console.log(`Agent:    ${agentAddr}`);
  console.log(`Merchant: ${env.merchant}`);
  console.log(`Caps:     total=${capTotal} per_call=${perCallCap} funding=${funding}`);
  console.log(`Expiry:   ${new Date(Number(expiryMs)).toISOString()} (in ${hours}h)`);

  const res = await client.signAndExecuteTransaction({
    transaction: tx,
    signer: owner,
    options: { showEffects: true, showEvents: true, showObjectChanges: true },
  });

  if (res.effects?.status.status !== 'success') {
    throw new Error(`Create failed: ${res.effects?.status.error}`);
  }
  await client.waitForTransaction({ digest: res.digest });

  const createdEvent = (res.events ?? []).find(
    (e) => e.type === `${env.packageId}::mandate::MandateCreated`,
  );
  const mandateId = (createdEvent?.parsedJson as { mandate_id?: string } | undefined)?.mandate_id;

  console.log('\n--- mandate created ---');
  console.log(`digest:      ${res.digest}`);
  console.log(`explorer:    https://suiscan.xyz/testnet/tx/${res.digest}`);
  console.log(`MANDATE_ID:  ${mandateId ?? '(event missing)'}`);
  console.log('\nPaste into .env:');
  console.log(`MANDATE_ID=${mandateId ?? ''}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
