import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  SUI_RPC_URL: z.string().url().default('https://fullnode.testnet.sui.io:443'),
  REINS_PACKAGE_ID: z.string().min(3),
  USDC_COIN_TYPE: z.string().min(3),
  PRICE: z.coerce.number().int().positive().default(100_000),
  PORT: z.coerce.number().int().positive().default(8787),
  CORS_ORIGIN: z.string().default('*'),
  // Secrets / demo wiring — optional so the server can boot before integration.
  REINS_SPONSOR_KEY: z.string().optional(),
  AGENT_KEY: z.string().optional(),
  MANDATE_ID: z.string().optional(),
  MERCHANT_ADDRESS: z.string().optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = parsed.data;

/** Returns the secrets/wiring required to run a payment, or throws a clear error. */
export function requireRuntime() {
  const missing: string[] = [];
  if (!config.REINS_SPONSOR_KEY) missing.push('REINS_SPONSOR_KEY');
  if (!config.AGENT_KEY) missing.push('AGENT_KEY');
  if (!config.MANDATE_ID) missing.push('MANDATE_ID');
  if (!config.MERCHANT_ADDRESS) missing.push('MERCHANT_ADDRESS');
  if (missing.length > 0) {
    throw new Error(`Missing required env for this operation: ${missing.join(', ')}`);
  }
  return {
    sponsorKey: config.REINS_SPONSOR_KEY as string,
    agentKey: config.AGENT_KEY as string,
    mandateId: config.MANDATE_ID as string,
    merchant: config.MERCHANT_ADDRESS as string,
  };
}
