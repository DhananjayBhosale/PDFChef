/**
 * XML 1.0's `Char`: tab, newline, return, and U+0020 to U+D7FF, U+E000 to U+FFFD, U+10000 up.
 * U+FFFE, U+FFFF and a lone surrogate made Word refuse the file (review F-10). `for...of` hands a
 * lone surrogate over as one code unit in the D800-DFFF range, so the ranges leave it out.
 */
export const isXmlChar = (code: number) => code === 0x9 || code === 0xa || code === 0xd
  || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || code >= 0x10000;

export const escapeXml = (value: string): string => {
  let escaped = '';

  for (const char of value) {
    if (char === '&') escaped += '&amp;';
    else if (char === '<') escaped += '&lt;';
    else if (char === '>') escaped += '&gt;';
    else if (char === '"') escaped += '&quot;';
    else if (char === "'") escaped += '&apos;';
    else if (isXmlChar(char.codePointAt(0) ?? 0)) escaped += char;
  }

  return escaped;
};
