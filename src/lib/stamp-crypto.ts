export const STAMP_ENC_MAGIC = 'JDSTAMP1';
export const STAMP_ENC_ITERATIONS = 600_000;
export const MIN_PASSPHRASE_LENGTH = 16;

const SALT_LEN = 16;
const IV_LEN = 12;
const HEADER_LEN = 8 + 4 + SALT_LEN + IV_LEN; // 40 bytes

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Secure encryption is unavailable in this browser context.');
  }
  return subtle;
}

function toArrayBuffer(view: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy.buffer;
}

async function deriveAesKey(passphrase: string, salt: Uint8Array, iterations: number, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  const subtle = getSubtle();
  const enc = new TextEncoder();
  const baseKey = await subtle.importKey(
    'raw',
    enc.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

/**
 * Encrypts a stamp SVG string into the compact binary `stamp.enc` envelope:
 * [8B "JDSTAMP1"][4B uint32BE iterations][16B salt][12B iv][AES-256-GCM ciphertext + 16B tag]
 */
export async function encryptStampEnvelope(
  svgText: string,
  passphrase: string,
  iterations = STAMP_ENC_ITERATIONS,
): Promise<Uint8Array> {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_LEN));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LEN));
  const key = await deriveAesKey(passphrase, salt, iterations, 'encrypt');
  const subtle = getSubtle();
  const plainBytes = new TextEncoder().encode(svgText);
  const encryptedBuf = await subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(plainBytes),
  );
  const cipherBytes = new Uint8Array(encryptedBuf);

  const out = new Uint8Array(HEADER_LEN + cipherBytes.length);
  out.set(new TextEncoder().encode(STAMP_ENC_MAGIC), 0);
  new DataView(out.buffer).setUint32(8, iterations, false);
  out.set(salt, 12);
  out.set(iv, 12 + SALT_LEN);
  out.set(cipherBytes, HEADER_LEN);
  return out;
}

export async function decryptStampEnvelope(envelopeBytes: Uint8Array, passphrase: string): Promise<string> {
  if (envelopeBytes.byteLength < HEADER_LEN + 16) {
    throw new Error('The bundled stamp file is damaged. Re-run encrypt-stamp or import a stamp file in Settings.');
  }

  const magic = new TextDecoder('ascii').decode(envelopeBytes.subarray(0, 8));
  if (magic !== STAMP_ENC_MAGIC) {
    throw new Error('The bundled stamp file is corrupted or unrecognized.');
  }

  const iterations = new DataView(envelopeBytes.buffer, envelopeBytes.byteOffset, envelopeBytes.byteLength).getUint32(8, false);
  if (iterations < 100_000 || iterations > 5_000_000) {
    throw new Error('The bundled stamp file has invalid key settings.');
  }

  const salt = envelopeBytes.subarray(12, 12 + SALT_LEN);
  const iv = envelopeBytes.subarray(12 + SALT_LEN, HEADER_LEN);
  const ciphertext = envelopeBytes.subarray(HEADER_LEN);

  try {
    const key = await deriveAesKey(passphrase, salt, iterations, 'decrypt');
    const subtle = getSubtle();
    const plainBuf = await subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(ciphertext),
    );
    return new TextDecoder().decode(plainBuf);
  } catch {
    throw new Error('Wrong passphrase. Check for caps lock or typos and try again.');
  }
}
