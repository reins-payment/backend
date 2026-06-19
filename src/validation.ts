import { Transaction } from '@mysten/sui/transactions';
import { fromBase64, normalizeSuiAddress } from '@mysten/sui/utils';
import { config } from './config';

/**
 * Guard the sponsor key: only sign transactions whose every command is a
 * MoveCall to `reins::mandate::spend` on the configured package. Anything else
 * (arbitrary transfers, other packages, multiple unknown calls) is rejected.
 */
export function assertOnlyMandateSpend(kindBytesB64: string): void {
  const tx = Transaction.fromKind(fromBase64(kindBytesB64));
  const data = tx.getData();
  const commands = data.commands ?? [];

  if (commands.length === 0) {
    throw new Error('empty transaction');
  }

  const expectedPackage = normalizeSuiAddress(config.REINS_PACKAGE_ID);

  for (const command of commands) {
    const moveCall = (command as { MoveCall?: { package: string; module: string; function: string } })
      .MoveCall;
    if (!moveCall) {
      throw new Error('sponsor only allows MoveCall commands');
    }
    if (
      normalizeSuiAddress(moveCall.package) !== expectedPackage ||
      moveCall.module !== 'mandate' ||
      moveCall.function !== 'spend'
    ) {
      throw new Error('sponsor only signs reins::mandate::spend');
    }
  }
}
