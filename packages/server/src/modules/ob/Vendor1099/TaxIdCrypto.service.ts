import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'crypto';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ERRORS } from './Vendor1099.constants';

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const HKDF_INFO = 'evenbooks:vendor-tax-id:v1';

/** The vendor the value belongs to, as GCM additional authenticated data. */
function aad(vendorId: number): Buffer {
  if (!Number.isInteger(vendorId) || vendorId <= 0) {
    throw new Error('A tax ID is bound to a vendor id.');
  }
  return Buffer.from(`vendor:${vendorId}`, 'utf8');
}

/** Reads the key at call time so an operator can add it without a code change. */
export type TaxIdKeySource = () => string | undefined;

const envKey: TaxIdKeySource = () => process.env.TAX_ID_ENCRYPTION_KEY;

/**
 * Evenbooks M7-3a: encrypts vendor tax IDs at rest with AES-256-GCM, following
 * TwoFactorCryptoService. Stored value: `v1:<iv>:<auth tag>:<ciphertext>`
 * (base64url). The vendor id is the GCM additional authenticated data, so a
 * ciphertext copied onto another vendor's row fails to decrypt. There is NO
 * fallback key: without TAX_ID_ENCRYPTION_KEY a tax
 * ID is refused, so a plain-text ID is never stored.
 */
@Injectable()
export class TaxIdCryptoService {
  private readonly keySource: TaxIdKeySource;

  constructor(@Optional() keySource?: TaxIdKeySource) {
    this.keySource = typeof keySource === 'function' ? keySource : envKey;
  }

  public isAvailable(): boolean {
    return !!this.keySource();
  }

  public encrypt(plainText: string, vendorId: number): string {
    const key = this.key();
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    cipher.setAAD(aad(vendorId));
    const cipherText = Buffer.concat([
      cipher.update(plainText, 'utf8'),
      cipher.final(),
    ]);
    return [
      VERSION,
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      cipherText.toString('base64url'),
    ].join(':');
  }

  public decrypt(value: string, vendorId: number): string {
    const [version, iv, tag, cipherText] = String(value).split(':');
    if (version !== VERSION || !iv || !tag || cipherText === undefined) {
      throw new Error('Unsupported tax ID format.');
    }
    const decipher = createDecipheriv(
      ALGORITHM,
      this.key(),
      Buffer.from(iv, 'base64url'),
    );
    decipher.setAAD(aad(vendorId));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(cipherText, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }

  private key(): Buffer {
    const material = this.keySource();
    if (!material) {
      throw new ServiceError(
        ERRORS.TAX_ID_ENCRYPTION_UNAVAILABLE,
        'Tax IDs cannot be stored or read: TAX_ID_ENCRYPTION_KEY is not configured on the server.',
        null,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    return Buffer.from(
      hkdfSync('sha256', material, Buffer.alloc(0), HKDF_INFO, 32),
    );
  }
}
