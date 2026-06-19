import { SuiClient } from '@mysten/sui/client';
import { Transaction } from '@mysten/sui/transactions';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { fromBase64, toBase64, normalizeSuiAddress } from '@mysten/sui/utils';
import { config } from './config';

const SUI_CLOCK = '0x6';
const SUI_COIN = '0x2::sui::SUI';

export const client = new SuiClient({ url: config.SUI_RPC_URL });

export function keypairFromSecret(secret: string): Ed25519Keypair {
  return Ed25519Keypair.fromSecretKey(secret);
}

/**
 * Build the agent's `reins::mandate::spend` call as a bare transaction *kind*
 * (no gas, no sender). This is what the agent hands to the sponsor.
 */
export async function buildSpendKindBytes(params: {
  mandateId: string;
  amount: number;
  merchant: string;
}): Promise<string> {
  const tx = new Transaction();
  tx.moveCall({
    target: `${config.REINS_PACKAGE_ID}::mandate::spend`,
    typeArguments: [config.USDC_COIN_TYPE],
    arguments: [
      tx.object(params.mandateId),
      tx.pure.u64(params.amount),
      tx.pure.address(params.merchant),
      tx.object(SUI_CLOCK),
    ],
  });
  const kind = await tx.build({ client, onlyTransactionKind: true });
  return toBase64(kind);
}

/**
 * Sponsor side: take the agent's transaction kind, attach the sponsor as gas
 * owner + payer, build the full transaction, and sign the sponsor half.
 */
export async function sponsorSpend(params: {
  kindBytesB64: string;
  sender: string;
  sponsorSecret: string;
}): Promise<{ txBytesB64: string; sponsorSignature: string; sponsor: string }> {
  const sponsor = keypairFromSecret(params.sponsorSecret);
  const sponsorAddress = sponsor.toSuiAddress();

  const tx = Transaction.fromKind(fromBase64(params.kindBytesB64));
  tx.setSender(params.sender);
  tx.setGasOwner(sponsorAddress);
  tx.setGasBudget(20_000_000);

  const coins = await client.getCoins({ owner: sponsorAddress, coinType: SUI_COIN, limit: 5 });
  if (coins.data.length === 0) {
    throw new Error(`Sponsor ${sponsorAddress} has no SUI gas coins`);
  }
  tx.setGasPayment(
    coins.data.map((c) => ({ objectId: c.coinObjectId, version: c.version, digest: c.digest })),
  );

  const txBytes = await tx.build({ client });
  const { signature } = await sponsor.signTransaction(txBytes);
  return { txBytesB64: toBase64(txBytes), sponsorSignature: signature, sponsor: sponsorAddress };
}

/**
 * Agent side: sign the sponsor-prepared transaction bytes and submit with both
 * signatures. The agent never needs SUI for gas.
 */
export async function executeWithAgent(params: {
  txBytesB64: string;
  sponsorSignature: string;
  agentSecret: string;
}): Promise<{ digest: string }> {
  const agent = keypairFromSecret(params.agentSecret);
  const txBytes = fromBase64(params.txBytesB64);
  const { signature: agentSignature } = await agent.signTransaction(txBytes);

  const res = await client.executeTransactionBlock({
    transactionBlock: txBytes,
    signature: [agentSignature, params.sponsorSignature],
    options: { showEffects: true, showEvents: true },
  });

  if (res.effects?.status.status !== 'success') {
    throw new Error(`Spend failed on-chain: ${res.effects?.status.error ?? 'unknown error'}`);
  }
  await client.waitForTransaction({ digest: res.digest });
  return { digest: res.digest };
}

export interface PaymentReceipt {
  mandate_id: string;
  agent: string;
  merchant: string;
  amount: string;
  spent_total: string;
  remaining: string;
  timestamp_ms: string;
}

export type ReceiptCheck =
  | { ok: true; receipt: PaymentReceipt; digest: string }
  | { ok: false; reason: string };

/** Verify a tx digest really emitted a matching PaymentReceipt on-chain. */
export async function verifyReceipt(digest: string): Promise<ReceiptCheck> {
  let block;
  try {
    block = await client.getTransactionBlock({ digest, options: { showEvents: true } });
  } catch (e) {
    return { ok: false, reason: `transaction not found: ${String(e)}` };
  }

  const eventType = `${config.REINS_PACKAGE_ID}::mandate::PaymentReceipt`;
  const event = (block.events ?? []).find((e) => e.type === eventType);
  if (!event) return { ok: false, reason: 'no PaymentReceipt event in transaction' };

  const receipt = event.parsedJson as PaymentReceipt;
  if (
    config.MERCHANT_ADDRESS &&
    normalizeSuiAddress(receipt.merchant) !== normalizeSuiAddress(config.MERCHANT_ADDRESS)
  ) {
    return { ok: false, reason: 'receipt merchant does not match configured merchant' };
  }
  if (Number(receipt.amount) < config.PRICE) {
    return { ok: false, reason: 'receipt amount is below the required price' };
  }
  return { ok: true, receipt, digest };
}
