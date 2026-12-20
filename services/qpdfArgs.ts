/**
 * qpdf's arguments for Protect PDF. AES-256 (R6) takes any Unicode password; AES-128 (R4) accepts
 * Hindi or Russian with only a warning and writes a file other readers refuse (review C-2). The
 * `--user-password=` form keeps a password that starts with "-" or "@" from being read as an option
 * or an argument file (review C-22).
 */
export const protectArgs = (password: string) => [
  '--encrypt',
  `--user-password=${password}`,
  `--owner-password=${password}`,
  '--bits=256',
  '--print=full',
  '--modify=none',
  '--extract=n',
  '--',
  'input.pdf',
  'output.pdf',
];
