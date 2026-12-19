import { MfaMethodRegistry } from './MfaMethodRegistry.service';
import { RecoveryCodeMfaMethod } from './RecoveryCodeMfaMethod';
import { TotpMfaMethod } from './TotpMfaMethod';
import { WebAuthnMfaMethod } from './WebAuthnMfaMethod';

describe('MfaMethodRegistry.hasAnyEnrolled', () => {
  it('reads every method through the given transaction', async () => {
    const trx = { id: 'trx' } as any;
    const twoFactor: any = { isEnabled: jest.fn(async () => false) };
    const webAuthn: any = { hasCredentials: jest.fn(async () => false) };
    const registry = new MfaMethodRegistry(
      new TotpMfaMethod(twoFactor),
      new WebAuthnMfaMethod(webAuthn),
      new RecoveryCodeMfaMethod(twoFactor, webAuthn),
    );

    await expect(registry.hasAnyEnrolled(7, trx)).resolves.toBe(false);

    for (const read of [twoFactor.isEnabled, webAuthn.hasCredentials]) {
      expect(read).toHaveBeenCalledTimes(2);
      expect(read.mock.calls).toEqual([
        [7, trx],
        [7, trx],
      ]);
    }
  });
});
