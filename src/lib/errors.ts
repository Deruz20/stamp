export const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024; // 100 MB safety guard
export const MAX_IOS_CANVAS_PIXELS = 16_000_000; // Safe margin below 16.7M Safari iOS canvas limit

export type FriendlyErrorKind =
  | 'wrong-passphrase'
  | 'unsupported-file'
  | 'corrupt-file'
  | 'word-file'
  | 'password-pdf'
  | 'signed-pdf'
  | 'too-large'
  | 'save-failed'
  | 'share-failed'
  | 'storage-blocked'
  | 'generic';

export function friendlyErrorMessage(kind: FriendlyErrorKind, detail?: string): string {
  switch (kind) {
    case 'wrong-passphrase':
      return 'Wrong passphrase. Check for caps lock or typos and try again.';
    case 'word-file':
      return 'Save it as PDF first, then open it here.';
    case 'password-pdf':
      return 'This PDF is password-protected. Remove the password first, then open it here.';
    case 'signed-pdf':
      return 'This PDF is digitally signed. Stamping and saving will invalidate the signature.';
    case 'too-large':
      return 'This file is too large for this device. Try a smaller file or lower photo resolution.';
    case 'save-failed':
      return 'Could not save the stamped file. Check free space on your device and try again.';
    case 'share-failed':
      return 'Could not share the file. Tap Save instead to download a copy.';
    case 'storage-blocked':
      return 'Device storage is blocked or full. Allow site data or free up space so your stamp can stay saved.';
    case 'unsupported-file':
      return 'This file type is not supported. Open a PDF, JPG, or PNG file.';
    case 'corrupt-file':
      return detail || 'This file could not be read. Check that it is not damaged and try opening it again.';
    case 'generic':
    default:
      return detail || 'Something went wrong. Try again.';
  }
}

export function classifyStorageError(err: unknown): string {
  const rec = typeof err === 'object' && err !== null ? (err as { name?: unknown; message?: unknown }) : null;
  const msg = typeof rec?.message === 'string' ? rec.message.toLowerCase() : '';
  const name = typeof rec?.name === 'string' ? rec.name : '';
  if (
    name === 'QuotaExceededError' ||
    name === 'SecurityError' ||
    msg.includes('quota') ||
    msg.includes('blocked') ||
    msg.includes('storage') ||
    msg.includes('indexeddb')
  ) {
    return friendlyErrorMessage('storage-blocked');
  }
  return friendlyErrorMessage('generic', typeof rec?.message === 'string' ? rec.message : undefined);
}
