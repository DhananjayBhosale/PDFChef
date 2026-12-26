const isWellFormedUtf16 = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const next = value.charCodeAt(++index);
      if (next < 0xdc00 || next > 0xdfff) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
};

/** A file name the native side accepts: no path parts, whole characters, at most 180 units (so never above the native 720 bytes). */
export const isNativeDisplayName = (value: unknown): value is string =>
  typeof value === 'string'
  && value.trim().length > 0
  && value.length <= 180
  && !/[\0/\\]/.test(value)
  && value !== '.'
  && value !== '..'
  && isWellFormedUtf16(value);

/** The name a native reader shows: the document's own, or a plain one when it cannot be shown. */
export const nativeReaderName = (name: string | null): string =>
  isNativeDisplayName(name) ? name : 'Document.pdf';
