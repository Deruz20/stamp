import { describe, expect, it } from 'vitest';
import {
  decryptStampEnvelope,
  encryptStampEnvelope,
  MIN_PASSPHRASE_LENGTH,
  STAMP_ENC_MAGIC,
} from '../src/lib/stamp-crypto';

describe('encrypted stamp bundle (PBKDF2-SHA256 + AES-256-GCM)', () => {
  it('encrypts and decrypts an SVG stamp with a 16+ char passphrase', async () => {
    const sample = '<svg viewBox="0 0 700 449"><g id="date"></g></svg>';
    const pass = 'Jiddah-School-2026-Key!';
    const envelope = await encryptStampEnvelope(sample, pass, 100_000);

    expect(new TextDecoder('ascii').decode(envelope.subarray(0, 8))).toBe(STAMP_ENC_MAGIC);
    const decrypted = await decryptStampEnvelope(envelope, pass);
    expect(decrypted).toBe(sample);
  });

  it('uses random salt and IV on every encryption', async () => {
    const pass = 'Another-Long-School-Pass';
    const e1 = await encryptStampEnvelope('<svg/>', pass, 100_000);
    const e2 = await encryptStampEnvelope('<svg/>', pass, 100_000);
    expect(e1).not.toEqual(e2);
  });

  it('rejects short passphrases, wrong passphrases, and corrupted envelopes cleanly', async () => {
    await expect(encryptStampEnvelope('<svg/>', 'too-short', 100_000)).rejects.toThrow(
      new RegExp(String(MIN_PASSPHRASE_LENGTH)),
    );

    const envelope = await encryptStampEnvelope('<svg>secret</svg>', 'Correct-Passphrase-99', 100_000);
    await expect(decryptStampEnvelope(envelope, 'Wrong-Passphrase-1234')).rejects.toThrow(/Wrong passphrase/);

    const corrupted = envelope.slice();
    corrupted[0] = 0;
    await expect(decryptStampEnvelope(corrupted, 'Correct-Passphrase-99')).rejects.toThrow(/corrupted/);
  });
});
