/**
 * Mint mock USDC to a recipient. Requires the publisher key (holder of the
 * `TreasuryCap<MOCK_USDC>`) and the TreasuryCap object ID. Reads everything
 * else from `.env`.
 *
 * Usage:
 *   pnpm mint -- --to 0x… --amount 1
 *   pnpm mint -- --to 0x… --amount 1000000 --base
 *
 * `--amount` is human USDC (1 = 1 USDC = 1_000_000 base units) unless
 * `--base` is set, in which case the value is already in base units.
 */
import 'dotenv/config';
import { SuiClient, getFullnodeUrl } from '@mysten/sui/client';
import { Transaction } from '@mysten/sui/transactions';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';

const USDC_DECIMALS = 6;

function arg(name: string): string | undefined {
  const idx = process.argv.findIndex((a) => a === `--${name}`);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}
function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function parseUsdc(value: string): bigint {
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error(`invalid amount: ${value}`);
  const [whole, frac = ''] = value.split('.');
  if (frac.length > USDC_DECIMALS) throw new Error(`max ${USDC_DECIMALS} decimals`);
  const padded = (frac + '0'.repeat(USDC_DECIMALS)).slice(0, USDC_DECIMALS);
  return BigInt(whole) * 10n ** BigInt(USDC_DECIMALS) + BigInt(padded || '0');
}

async function main() {
  const to = arg('to');
  const rawAmount = arg('amount');
  if (!to || !rawAmount) {
    console.error('usage: pnpm mint -- --to <address> --amount <usdc> [--base]');
    process.exit(2);
  }

  const env = {
    rpc: process.env.SUI_RPC_URL ?? getFullnodeUrl('testnet'),
    packageId: process.env.REINS_PACKAGE_ID,
    treasuryCapId: process.env.TREASURY_CAP_ID,
    publisherKey: process.env.PUBLISHER_KEY ?? process.env.REINS_SPONSOR_KEY,
  };
  const missing = Object.entries(env)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) {
    console.error(`Missing env: ${missing.join(', ')}`);
    process.exit(2);
  }

  const amountBase = flag('base') ? BigInt(rawAmount) : parseUsdc(rawAmount);
  if (amountBase <= 0n) throw new Error('amount must be positive');

  const client = new SuiClient({ url: env.rpc as string });
  const publisher = Ed25519Keypair.fromSecretKey(env.publisherKey as string);
  const publisherAddr = publisher.toSuiAddress();

  const tx = new Transaction();
  tx.moveCall({
    target: `${env.packageId}::mock_usdc::mint`,
    arguments: [
      tx.object(env.treasuryCapId as string),
      tx.pure.u64(amountBase),
      tx.pure.address(to),
    ],
  });

  console.log(`Publisher: ${publisherAddr}`);
  console.log(`Minting ${amountBase} base (${Number(amountBase) / 10 ** USDC_DECIMALS} USDC) -> ${to}`);

  const res = await client.signAndExecuteTransaction({
    transaction: tx,
    signer: publisher,
    options: { showEffects: true, showObjectChanges: true },
  });

  if (res.effects?.status.status !== 'success') {
    throw new Error(`Mint failed: ${res.effects?.status.error}`);
  }
  await client.waitForTransaction({ digest: res.digest });

  const minted = (res.objectChanges ?? []).find(
    (c) => c.type === 'created' && (c as { objectType: string }).objectType.includes('::coin::Coin'),
  );

  console.log('\n--- mint ok ---');
  console.log(`digest:        ${res.digest}`);
  console.log(`explorer:      https://suiscan.xyz/testnet/tx/${res.digest}`);
  if (minted && 'objectId' in minted) {
    console.log(`coin object:   ${minted.objectId}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
