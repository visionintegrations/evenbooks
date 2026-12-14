import { TaxIdCryptoService } from './TaxIdCrypto.service';

const KEY = 'test-key-for-tax-ids-0123456789abcdef';

describe('M7-3a TaxIdCryptoService', () => {
  it('round-trips and never stores the plain text', () => {
    const crypto = new TaxIdCryptoService(() => KEY);
    const stored = crypto.encrypt('123456789', 5);
    expect(stored).not.toContain('123456789');
    expect(stored.startsWith('v1:')).toBe(true);
    expect(crypto.decrypt(stored, 5)).toBe('123456789');
  });

  it('uses a fresh IV for every value', () => {
    const crypto = new TaxIdCryptoService(() => KEY);
    expect(crypto.encrypt('123456789', 5)).not.toBe(
      crypto.encrypt('123456789', 5),
    );
  });

  it('reports unavailable and refuses to encrypt without a key', () => {
    const crypto = new TaxIdCryptoService(() => '');
    expect(crypto.isAvailable()).toBe(false);
    expect(() => crypto.encrypt('123456789', 5)).toThrow(
      expect.objectContaining({ errorType: 'TAX_ID_ENCRYPTION_UNAVAILABLE' }),
    );
  });

  it('refuses a value encrypted with another key', () => {
    const stored = new TaxIdCryptoService(() => KEY).encrypt('123456789', 5);
    const other = new TaxIdCryptoService(() => `${KEY}-other`);
    expect(() => other.decrypt(stored, 5)).toThrow();
  });

  it('binds the value to its vendor (GCM additional authenticated data)', () => {
    const crypto = new TaxIdCryptoService(() => KEY);
    const stored = crypto.encrypt('123456789', 5);
    expect(crypto.decrypt(stored, 5)).toBe('123456789');
    expect(() => crypto.decrypt(stored, 6)).toThrow();
    expect(() => crypto.encrypt('123456789', 0)).toThrow();
  });

  it('reads TAX_ID_ENCRYPTION_KEY from the environment by default', () => {
    const before = process.env.TAX_ID_ENCRYPTION_KEY;
    try {
      delete process.env.TAX_ID_ENCRYPTION_KEY;
      expect(new TaxIdCryptoService().isAvailable()).toBe(false);
      process.env.TAX_ID_ENCRYPTION_KEY = KEY;
      expect(new TaxIdCryptoService().isAvailable()).toBe(true);
    } finally {
      if (before === undefined) delete process.env.TAX_ID_ENCRYPTION_KEY;
      else process.env.TAX_ID_ENCRYPTION_KEY = before;
    }
  });
});
