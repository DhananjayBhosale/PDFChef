import assert from 'node:assert/strict';
import test from 'node:test';
import { escapeXml } from '../../services/xmlText.ts';

// Review F-10: U+FFFE, U+FFFF and lone surrogates passed into document.xml, and Word refused the file.
test('PDF to Word writes only characters XML 1.0 allows', () => {
  assert.equal(escapeXml('a￾b￿c\uD800d\uDFFFe\u0001f'), 'abcdef');
  assert.equal(escapeXml('tab\there\nline 😀 <&> "\''), 'tab\there\nline 😀 &lt;&amp;&gt; &quot;&apos;');
  assert.equal(escapeXml('�'), '�');
});
