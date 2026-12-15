import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  authenticationToJSON,
  base64urlToBuffer,
  browserSupportsWebAuthn,
  bufferToBase64url,
  createPasskey,
  passkeyAlreadyHere,
  passkeyCancelled,
  registrationToJSON,
  toCreationOptions,
  toRequestOptions,
  assertPasskey,
} from './webauthn';

const bytes = (...b: number[]) => new Uint8Array(b).buffer;
const arr = (b: ArrayBuffer | BufferSource) => Array.from(new Uint8Array(b as ArrayBuffer));

describe('base64url', () => {
  it('round-trips bytes that need the url-safe alphabet, without padding', () => {
    const raw = bytes(0xfb, 0xff, 0xbf, 0x00, 0x10);
    const text = bufferToBase64url(raw);
    expect(text).toBe('-_-_ABA');
    expect(text).not.toContain('=');
    expect(arr(base64urlToBuffer(text))).toEqual([0xfb, 0xff, 0xbf, 0x00, 0x10]);
  });

  it('reads padded and standard base64 too, and typed-array views at an offset', () => {
    expect(arr(base64urlToBuffer('+/+/ABA='))).toEqual([0xfb, 0xff, 0xbf, 0x00, 0x10]);
    const view = new Uint8Array([9, 1, 2, 3, 9]).subarray(1, 4);
    expect(bufferToBase64url(view)).toBe('AQID');
    expect(bufferToBase64url(new ArrayBuffer(0))).toBe('');
  });
});

describe('options from the engine', () => {
  it('creation options: challenge, user id and excluded ids become bytes; the rest passes through', () => {
    const o = toCreationOptions({
      challenge: 'AQID',
      rp: { name: 'Evenbooks', id: 'localhost' },
      user: { id: 'MTI', name: 'a@example.com', displayName: 'A Person' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      excludeCredentials: [{ id: 'BAUG', type: 'public-key', transports: ['internal'] }],
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
      attestation: 'none',
    });
    expect(arr(o.challenge)).toEqual([1, 2, 3]);
    expect(arr(o.user.id)).toEqual([49, 50]);
    expect(o.user.name).toBe('a@example.com');
    expect(o.rp).toEqual({ name: 'Evenbooks', id: 'localhost' });
    expect(arr(o.excludeCredentials![0]!.id)).toEqual([4, 5, 6]);
    expect(o.excludeCredentials![0]!.transports).toEqual(['internal']);
    expect(o.authenticatorSelection?.residentKey).toBe('preferred');
  });

  it('request options: challenge and allowed ids become bytes; an empty list stays empty (discoverable)', () => {
    const o = toRequestOptions({ challenge: 'AQID', rpId: 'localhost', userVerification: 'required' });
    expect(arr(o.challenge)).toEqual([1, 2, 3]);
    expect(o.allowCredentials).toEqual([]);
    expect(o.userVerification).toBe('required');
    const withAllow = toRequestOptions({
      challenge: 'AQID',
      allowCredentials: [{ id: 'BAUG', type: 'public-key' }],
    });
    expect(arr(withAllow.allowCredentials![0]!.id)).toEqual([4, 5, 6]);
  });
});

const fakeAttestation = () =>
  ({
    id: 'cred-1',
    rawId: bytes(1, 2),
    type: 'public-key',
    authenticatorAttachment: 'platform',
    getClientExtensionResults: () => ({ credProps: { rk: true } }),
    response: {
      clientDataJSON: bytes(3),
      attestationObject: bytes(4, 5),
      getTransports: () => ['internal'],
    },
  }) as unknown as PublicKeyCredential;

const fakeAssertion = (userHandle: ArrayBuffer | null = bytes(9)) =>
  ({
    id: 'cred-1',
    rawId: bytes(1, 2),
    type: 'public-key',
    authenticatorAttachment: null,
    getClientExtensionResults: () => ({}),
    response: { clientDataJSON: bytes(3), authenticatorData: bytes(6), signature: bytes(7, 8), userHandle },
  }) as unknown as PublicKeyCredential;

describe('browser answers to JSON', () => {
  it('a new passkey: the fields the engine verifies, base64url-encoded', () => {
    expect(registrationToJSON(fakeAttestation())).toEqual({
      id: 'cred-1',
      rawId: 'AQI',
      type: 'public-key',
      response: { clientDataJSON: 'Aw', attestationObject: 'BAU', transports: ['internal'] },
      clientExtensionResults: { credProps: { rk: true } },
      authenticatorAttachment: 'platform',
    });
  });

  it('an assertion, with and without a user handle', () => {
    expect(authenticationToJSON(fakeAssertion())).toEqual({
      id: 'cred-1',
      rawId: 'AQI',
      type: 'public-key',
      response: { clientDataJSON: 'Aw', authenticatorData: 'Bg', signature: 'Bwg', userHandle: 'CQ' },
      clientExtensionResults: {},
    });
    const noHandle = authenticationToJSON(fakeAssertion(null)) as { response: Record<string, unknown> };
    expect(noHandle.response).not.toHaveProperty('userHandle');
  });
});

describe('browser calls', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('createPasskey and assertPasskey call navigator.credentials and return the JSON string', async () => {
    const create = vi.fn(async () => fakeAttestation());
    const get = vi.fn(async () => fakeAssertion());
    vi.stubGlobal('navigator', { credentials: { create, get } });
    const made = await createPasskey(
      JSON.stringify({
        challenge: 'AQID',
        user: { id: 'MTI', name: 'a', displayName: 'A' },
        rp: { name: 'E' },
      }),
    );
    expect(JSON.parse(made).response.attestationObject).toBe('BAU');
    const call = create.mock.calls[0] as unknown as [CredentialCreationOptions];
    expect(arr(call[0].publicKey!.challenge)).toEqual([1, 2, 3]);
    const used = await assertPasskey(JSON.stringify({ challenge: 'AQID' }));
    expect(JSON.parse(used).response.signature).toBe('Bwg');
  });

  it('a prompt that returns nothing counts as cancelled', async () => {
    vi.stubGlobal('navigator', { credentials: { get: async () => null } });
    const err = await assertPasskey(JSON.stringify({ challenge: 'AQID' })).catch((e) => e);
    expect(passkeyCancelled(err)).toBe(true);
  });

  it('classifies browser errors by name', () => {
    expect(passkeyCancelled(new DOMException('x', 'NotAllowedError'))).toBe(true);
    expect(passkeyCancelled(new DOMException('x', 'AbortError'))).toBe(true);
    expect(passkeyCancelled(new Error('x'))).toBe(false);
    expect(passkeyAlreadyHere(new DOMException('x', 'InvalidStateError'))).toBe(true);
    expect(passkeyAlreadyHere(new DOMException('x', 'NotAllowedError'))).toBe(false);
  });

  it('support check needs PublicKeyCredential and navigator.credentials.get', () => {
    vi.stubGlobal('PublicKeyCredential', undefined);
    expect(browserSupportsWebAuthn()).toBe(false);
    vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {});
    vi.stubGlobal('navigator', { credentials: { get: () => null } });
    expect(browserSupportsWebAuthn()).toBe(true);
  });
});
