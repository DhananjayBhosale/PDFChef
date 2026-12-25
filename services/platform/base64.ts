/**
 * Base64 for the chunks that cross the native bridge. Every document byte read from or written to
 * the device goes through here, so it uses the engine's own conversion where there is one
 * (Android WebView 140, iOS 18.2) and plain loops elsewhere.
 */
// Taken once, as the app starts: PDF.js later adds its own, much slower than the loops here, to an
// engine that has none.
const engineToBase64 = (Uint8Array.prototype as { toBase64?: () => string }).toBase64;
const engineFromBase64 = (Uint8Array as {
  fromBase64?: (value: string, options: { lastChunkHandling: 'strict' }) => Uint8Array;
}).fromBase64;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export const bytesToBase64 = (bytes: Uint8Array): string => {
  if (engineToBase64) return engineToBase64.call(bytes);
  let binary = '';
  const block = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += block) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + block, bytes.length)));
  }
  return btoa(binary);
};

/**
 * The bytes of one canonical base64 string: standard alphabet, padded, unused bits zero, no
 * whitespace. Anything else is null. The result is the only string bytesToBase64 gives for them.
 */
export const canonicalBase64ToBytes = (value: string): Uint8Array | null => {
  if (value.length % 4 !== 0) return null;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  // Both decoders below skip whitespace; the length check after them refuses it.
  const length = (value.length / 4) * 3 - padding;
  let bytes: Uint8Array;
  try {
    if (engineFromBase64) {
      bytes = engineFromBase64.call(Uint8Array, value, { lastChunkHandling: 'strict' });
    } else {
      // The native decoder refuses non-zero unused bits itself; atob does not.
      if (padding && ALPHABET.indexOf(value[value.length - padding - 1]) % (padding === 2 ? 16 : 4) !== 0) return null;
      const binary = atob(value);
      bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    }
  } catch {
    return null;
  }
  return bytes.length === length ? bytes : null;
};
