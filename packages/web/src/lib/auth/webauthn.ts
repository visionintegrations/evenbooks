/**
 * Passkeys (WebAuthn) in the browser, with the native `navigator.credentials` API (G36,
 * design/m8-g36-g37-passkeys-google.md). The engine sends options as JSON with binary fields in base64url
 * (`options_json`) and expects the browser's answer back as JSON (`credential_json`), in the shape its WebAuthn
 * library reads (`RegistrationResponseJSON` / `AuthenticationResponseJSON`). This module converts both ways.
 */

/** base64url (no padding) to bytes. Accepts standard base64 and padding too. */
export function base64urlToBuffer(value: string): ArrayBuffer {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/** Bytes to base64url without padding. */
export function bufferToBase64url(value: ArrayBuffer | ArrayBufferView): string {
  const bytes =
    value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** True when this browser can create and use passkeys at all. */
export function browserSupportsWebAuthn(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential === 'function' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.credentials?.get === 'function'
  );
}

interface DescriptorJSON {
  id: string;
  type?: string;
  transports?: string[];
}

const toDescriptor = (d: DescriptorJSON): PublicKeyCredentialDescriptor => ({
  id: base64urlToBuffer(d.id),
  type: 'public-key',
  ...(d.transports ? { transports: d.transports as AuthenticatorTransport[] } : {}),
});

/** Engine registration options (JSON) to what `navigator.credentials.create` takes. */
export function toCreationOptions(json: Record<string, unknown>): PublicKeyCredentialCreationOptions {
  const user = json.user as { id: string; name: string; displayName: string };
  const exclude = (json.excludeCredentials as DescriptorJSON[] | undefined) ?? [];
  return {
    ...(json as unknown as PublicKeyCredentialCreationOptions),
    challenge: base64urlToBuffer(json.challenge as string),
    user: { ...user, id: base64urlToBuffer(user.id) },
    excludeCredentials: exclude.map(toDescriptor),
  };
}

/** Engine authentication options (JSON) to what `navigator.credentials.get` takes. */
export function toRequestOptions(json: Record<string, unknown>): PublicKeyCredentialRequestOptions {
  const allow = (json.allowCredentials as DescriptorJSON[] | undefined) ?? [];
  return {
    ...(json as unknown as PublicKeyCredentialRequestOptions),
    challenge: base64urlToBuffer(json.challenge as string),
    allowCredentials: allow.map(toDescriptor),
  };
}

const attachment = (cred: PublicKeyCredential) =>
  (cred as PublicKeyCredential & { authenticatorAttachment?: string | null }).authenticatorAttachment ??
  undefined;

/** A new credential to the JSON the engine verifies. */
export function registrationToJSON(cred: PublicKeyCredential): Record<string, unknown> {
  const r = cred.response as AuthenticatorAttestationResponse;
  const transports = typeof r.getTransports === 'function' ? r.getTransports() : undefined;
  return {
    id: cred.id,
    rawId: bufferToBase64url(cred.rawId),
    type: cred.type,
    response: {
      clientDataJSON: bufferToBase64url(r.clientDataJSON),
      attestationObject: bufferToBase64url(r.attestationObject),
      ...(transports ? { transports } : {}),
    },
    clientExtensionResults: cred.getClientExtensionResults?.() ?? {},
    ...(attachment(cred) ? { authenticatorAttachment: attachment(cred) } : {}),
  };
}

/** An assertion (sign-in or confirmation) to the JSON the engine verifies. */
export function authenticationToJSON(cred: PublicKeyCredential): Record<string, unknown> {
  const r = cred.response as AuthenticatorAssertionResponse;
  return {
    id: cred.id,
    rawId: bufferToBase64url(cred.rawId),
    type: cred.type,
    response: {
      clientDataJSON: bufferToBase64url(r.clientDataJSON),
      authenticatorData: bufferToBase64url(r.authenticatorData),
      signature: bufferToBase64url(r.signature),
      ...(r.userHandle ? { userHandle: bufferToBase64url(r.userHandle) } : {}),
    },
    clientExtensionResults: cred.getClientExtensionResults?.() ?? {},
    ...(attachment(cred) ? { authenticatorAttachment: attachment(cred) } : {}),
  };
}

/** Asks the browser to make a passkey from the engine's `options_json`; returns the `credential_json` string. */
export async function createPasskey(optionsJson: string): Promise<string> {
  const publicKey = toCreationOptions(JSON.parse(optionsJson) as Record<string, unknown>);
  const cred = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential | null;
  if (!cred) throw new DOMException('No passkey was made.', 'NotAllowedError');
  return JSON.stringify(registrationToJSON(cred));
}

/** Asks the browser to use a passkey for the engine's `options_json`; returns the `credential_json` string. */
export async function assertPasskey(optionsJson: string): Promise<string> {
  const publicKey = toRequestOptions(JSON.parse(optionsJson) as Record<string, unknown>);
  const cred = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential | null;
  if (!cred) throw new DOMException('No passkey was chosen.', 'NotAllowedError');
  return JSON.stringify(authenticationToJSON(cred));
}

const domName = (e: unknown) =>
  e && typeof e === 'object' && 'name' in e ? String((e as { name: unknown }).name) : '';

/** The person closed or cancelled the browser's passkey prompt (or it timed out): show nothing. */
export const passkeyCancelled = (e: unknown) => ['NotAllowedError', 'AbortError'].includes(domName(e));

/** The browser already holds a passkey for this account (`excludeCredentials` matched). */
export const passkeyAlreadyHere = (e: unknown) => domName(e) === 'InvalidStateError';

/** A browser-side passkey failure (not an engine answer). */
export const isPasskeyBrowserError = (e: unknown) => e instanceof DOMException;

export const PASSKEY_TEXT = {
  alreadyHere: 'This device already has a passkey for this account.',
  notRegistered: 'That passkey is not registered here. Use your password instead.',
  tooSlow: 'That took too long. Try again.',
  browserFailed: 'Your browser could not use a passkey. Try again or use another way.',
  lastMethodRequired: 'Your company requires two-step verification. Add another method first.',
} as const;
