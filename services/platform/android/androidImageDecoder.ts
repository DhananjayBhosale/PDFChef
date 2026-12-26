import { Capacitor, registerPlugin } from '@capacitor/core';
import { ImageOpenError, type NativeImageDecoder } from '../../imageIntake.ts';
import { ANDROID_DOCUMENT_MAXIMUM_CHUNK_BYTES, decodeBase64 } from './androidDocuments.ts';
import { bytesToBase64 } from '../base64.ts';

/**
 * Android's WebView cannot read HEIC photos, but Android itself can. The photo goes to the native
 * decoder in chunks, comes back as a JPEG of at most the requested pixels, and nothing is written
 * to disk on the way.
 */
export interface AndroidImageDecoderNativePlugin {
  begin(options: { byteLength: number }): Promise<unknown>;
  append(options: { sessionRef: string; data: string }): Promise<unknown>;
  convert(options: { sessionRef: string; maxPixels: number }): Promise<unknown>;
  read(options: { sessionRef: string; offset: number; length: number }): Promise<unknown>;
  end(options: { sessionRef: string }): Promise<unknown>;
}

/** The native side refuses anything larger; no camera writes a HEIC photo this big. */
export const ANDROID_IMAGE_DECODER_MAXIMUM_INPUT_BYTES = 64 * 1024 * 1024;

const AndroidImageDecoderNative = registerPlugin<AndroidImageDecoderNativePlugin>('AndroidImageDecoder');

export const isAndroidImageDecoderAvailable = (): boolean =>
  Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('AndroidImageDecoder');

const invalidResponse = (): TypeError => new TypeError('Android image decoder response is invalid.');

const field = (value: unknown, key: string): unknown =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;

const count = (value: unknown, minimum: number, maximum: number): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw invalidResponse();
  }
  return value;
};

const problemOf = (error: unknown) =>
  new ImageOpenError(field(error, 'code') === 'IMAGE_TOO_LARGE' ? 'too-large' : 'unreadable');

/** A decoder for setNativeImageDecoder. One photo at a time: the native side holds one in memory. */
export const createAndroidImageDecoder = (
  native: AndroidImageDecoderNativePlugin = AndroidImageDecoderNative,
): NativeImageDecoder => {
  const convert = async (file: Blob, maxPixels: number): Promise<Blob> => {
    if (file.size < 1) throw new ImageOpenError('unreadable');
    if (file.size > ANDROID_IMAGE_DECODER_MAXIMUM_INPUT_BYTES) throw new ImageOpenError('too-large');
    let sessionRef: string;
    try {
      const ref = field(await native.begin({ byteLength: file.size }), 'sessionRef');
      if (typeof ref !== 'string' || ref.length < 1) throw invalidResponse();
      sessionRef = ref;
    } catch (error) {
      throw problemOf(error);
    }
    try {
      for (let offset = 0; offset < file.size; offset += ANDROID_DOCUMENT_MAXIMUM_CHUNK_BYTES) {
        const chunk = new Uint8Array(await file.slice(offset, offset + ANDROID_DOCUMENT_MAXIMUM_CHUNK_BYTES).arrayBuffer());
        await native.append({ sessionRef, data: bytesToBase64(chunk) });
      }
      const converted = await native.convert({ sessionRef, maxPixels });
      const byteLength = count(field(converted, 'byteLength'), 1, ANDROID_IMAGE_DECODER_MAXIMUM_INPUT_BYTES * 4);
      const parts: Uint8Array[] = [];
      for (let offset = 0; offset < byteLength;) {
        const length = Math.min(ANDROID_DOCUMENT_MAXIMUM_CHUNK_BYTES, byteLength - offset);
        const bytes = decodeBase64(field(await native.read({ sessionRef, offset, length }), 'data'), length);
        if (bytes.length !== length) throw invalidResponse();
        parts.push(bytes);
        offset += length;
      }
      return new Blob(parts, { type: 'image/jpeg' });
    } catch (error) {
      throw problemOf(error);
    } finally {
      await native.end({ sessionRef }).catch(() => undefined);
    }
  };

  let queue: Promise<unknown> = Promise.resolve();
  return (file, maxPixels) => {
    const run = queue.then(() => convert(file, maxPixels));
    queue = run.catch(() => undefined);
    return run;
  };
};
