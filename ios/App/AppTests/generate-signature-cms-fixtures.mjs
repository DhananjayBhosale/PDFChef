#!/usr/bin/env node
// Prints the base64 CMS fixtures used by PdfChefSignatureVerifierTests (key usage, extended key
// usage and RFC 3161 timestamp checks). Throwaway keys; nothing personal. The timestamp's time
// is the time this runs, so the document signer is valid for 2026 only and the tests check at
// 2028: valid at the timestamp, expired now. A second TSA certificate also ends on 1 Jan 2027, so
// at 2028 its timestamp is checked at the time it stamped. An RSA signer signs with MD5.
// Usage: node ios/App/AppTests/generate-signature-cms-fixtures.mjs
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const work = mkdtempSync(join(tmpdir(), 'pdfchef-cms-fixtures-'));
const openssl = (...args) => execFileSync('openssl', args, { cwd: work, stdio: 'pipe' });
const file = (name) => readFileSync(join(work, name));

writeFileSync(join(work, 'ext.cnf'), [
  '[root]', 'basicConstraints=critical,CA:true', 'keyUsage=critical,keyCertSign,cRLSign',
  'subjectKeyIdentifier=hash',
  '[document]', 'basicConstraints=critical,CA:false', 'keyUsage=critical,digitalSignature,nonRepudiation',
  'extendedKeyUsage=emailProtection,1.3.6.1.4.1.311.10.3.12', 'authorityKeyIdentifier=keyid',
  '[tls]', 'basicConstraints=critical,CA:false', 'keyUsage=critical,digitalSignature,keyEncipherment',
  'extendedKeyUsage=serverAuth', 'authorityKeyIdentifier=keyid',
  '[encipher]', 'basicConstraints=critical,CA:false', 'keyUsage=critical,keyEncipherment',
  'extendedKeyUsage=emailProtection', 'authorityKeyIdentifier=keyid',
  '[tsa]', 'basicConstraints=critical,CA:false', 'keyUsage=critical,digitalSignature',
  'extendedKeyUsage=critical,timeStamping', 'authorityKeyIdentifier=keyid', '',
].join('\n'));
writeFileSync(join(work, 'ts.cnf'), [
  '[tsa]', 'default_tsa = tsa1', '[tsa1]', `serial = ${join(work, 'serial')}`, 'signer_digest = sha256',
  'default_policy = 1.3.6.1.4.1.99999.1', 'digests = sha256', 'accuracy = secs:1', 'ess_cert_id_alg = sha256', '',
].join('\n'));
writeFileSync(join(work, 'serial'), '01\n');

const key = (name) => openssl('genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256', '-out', `${name}.key`);
key('root');
openssl('req', '-new', '-x509', '-key', 'root.key', '-subj', '/CN=PDF Chef CMS Test Root', '-sha256',
  '-not_before', '20260101000000Z', '-not_after', '20460101000000Z', '-extensions', 'root', '-config', 'ext.cnf',
  '-out', 'root.pem');
let serial = 10;
for (const [name, cn, until] of [
  ['document', 'PDF Chef Document Signer', '20270101000000Z'],
  ['tls', 'tls.example.test', '20460101000000Z'],
  ['encipher', 'PDF Chef Encipher Only', '20460101000000Z'],
  ['tsa', 'PDF Chef Test TSA', '20460101000000Z'],
  ['tsa-expired', 'PDF Chef Expired Test TSA', '20270101000000Z'],
  ['md5', 'PDF Chef MD5 Signer', '20460101000000Z'],
]) {
  if (name === 'md5') openssl('genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048', '-out', 'md5.key');
  else key(name);
  openssl('req', '-new', '-key', `${name}.key`, '-subj', `/CN=${cn}`, '-out', `${name}.csr`);
  openssl('x509', '-req', '-in', `${name}.csr`, '-CA', 'root.pem', '-CAkey', 'root.key', '-set_serial', String(serial++),
    '-sha256', '-not_before', '20260101000000Z', '-not_after', until, '-extfile', 'ext.cnf',
    '-extensions', { 'tsa-expired': 'tsa', md5: 'document' }[name] ?? name,
    '-out', `${name}.pem`);
}

// adbe.pkcs7.sha1 style: the CMS embeds the 20-byte SHA-1 digest of the signed ranges.
const digest = createHash('sha1').update('PDF Chef CMS fixture').digest();
writeFileSync(join(work, 'content.bin'), digest);
const sign = (signer, md = 'sha256') => {
  openssl('cms', '-sign', '-binary', '-nodetach', '-md', md, '-in', 'content.bin', '-signer', `${signer}.pem`,
    '-inkey', `${signer}.key`, '-outform', 'DER', '-out', `${signer}.cms`);
  return file(`${signer}.cms`);
};

// Minimal DER reader and writer, enough to add an unsigned attribute to the one SignerInfo.
function parse(buffer, offset = 0) {
  const tag = buffer[offset];
  let length = buffer[offset + 1];
  let header = 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    length = 0;
    for (let i = 0; i < count; i += 1) length = length * 256 + buffer[offset + 2 + i];
    header += count;
  }
  return { tag, header, length, start: offset, body: offset + header, end: offset + header + length };
}
function children(buffer, node) {
  const result = [];
  for (let offset = node.body; offset < node.end;) { const child = parse(buffer, offset); result.push(child); offset = child.end; }
  return result;
}
function encode(tag, body) {
  const length = body.length;
  const lengthBytes = length < 128 ? Buffer.from([length])
    : (() => { const bytes = []; for (let n = length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n % 256); return Buffer.from([0x80 | bytes.length, ...bytes]); })();
  return Buffer.concat([Buffer.from([tag]), lengthBytes, body]);
}
const slice = (buffer, node) => buffer.subarray(node.start, node.end);
const bodyOf = (buffer, node) => buffer.subarray(node.body, node.end);

function withTimestamp(cms, imprintSource, tsa = 'tsa') {
  const contentInfo = parse(cms);
  const [contentType, explicit] = children(cms, contentInfo);
  const signedData = children(cms, explicit)[0];
  const parts = children(cms, signedData);
  const signerInfos = parts[parts.length - 1];
  const signerInfo = children(cms, signerInfos)[0];
  const fields = children(cms, signerInfo);
  const signature = fields.find((field) => field.tag === 0x04);
  writeFileSync(join(work, 'imprint.bin'), imprintSource ?? bodyOf(cms, signature));
  openssl('ts', '-query', '-data', 'imprint.bin', '-sha256', '-cert', '-no_nonce', '-out', 'request.tsq');
  openssl('ts', '-reply', '-config', 'ts.cnf', '-queryfile', 'request.tsq', '-signer', `${tsa}.pem`, '-inkey', `${tsa}.key`,
    '-token_out', '-out', 'token.der');
  const token = file('token.der');
  const timestampOID = Buffer.from('060b2a864886f70d010910020e', 'hex');
  const attribute = encode(0x30, Buffer.concat([timestampOID, encode(0x31, token)]));
  const newSignerInfo = encode(0x30, Buffer.concat([...fields.map((field) => slice(cms, field)), encode(0xa1, attribute)]));
  const newSignerInfos = encode(0x31, newSignerInfo);
  const newSignedData = encode(0x30, Buffer.concat([...parts.slice(0, -1).map((part) => slice(cms, part)), newSignerInfos]));
  return encode(0x30, Buffer.concat([slice(cms, contentType), encode(0xa0, newSignedData)]));
}

const documentCMS = sign('document');
const output = {
  digest: digest.toString('hex'),
  root: openssl('x509', '-in', 'root.pem', '-outform', 'DER').toString('base64'),
  timestamped: withTimestamp(documentCMS).toString('base64'),
  wrongImprint: withTimestamp(documentCMS, Buffer.from('not the signature value')).toString('base64'),
  timestampedByExpiredTSA: withTimestamp(documentCMS, undefined, 'tsa-expired').toString('base64'),
  md5: sign('md5', 'md5').toString('base64'),
  tlsOnly: sign('tls').toString('base64'),
  encipherOnly: sign('encipher').toString('base64'),
};
rmSync(work, { recursive: true, force: true });
console.log(JSON.stringify(output, null, 2));
