import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTextBlocks } from '../../services/pdfTextBlocks.ts';
import {
  measureDevanagariStem, legacyPageFonts, readLegacyBlocks, legacyGlyphs, encodeLegacyDevanagari, convertLegacyDevanagariRun, isWellFormedDevanagariWord, krutiDevLikelihood, krutiDevToUnicode,
  krutiDevToUnicodeDetailed, legacyDevanagariFamily, walkmanChanakyaToUnicodeDetailed, reorderDrawnDevanagari, DRAWN_PRE_BASE_I, DRAWN_REPH,
} from '../../services/pdfDevanagariLegacy.ts';

test('legacy font names are recognised, subset prefix or not', () => {
  assert.equal(legacyDevanagariFamily('ABCDEE+Kruti Dev 010'), 'krutidev');
  assert.equal(legacyDevanagariFamily('PEEBMR+KrutiDev010,Bold'), 'krutidev');
  assert.equal(legacyDevanagariFamily('ABCDEE+DevLys 010'), 'krutidev');
  assert.equal(legacyDevanagariFamily('Chanakya'), 'chanakya');
  assert.equal(legacyDevanagariFamily('PPEEAS+Walkman-Chanakya905Normal'), 'walkman-chanakya');
  assert.equal(legacyDevanagariFamily('OOJLKC+Chandini-Normal'), 'other');
  assert.equal(legacyDevanagariFamily('ABCDEE+Mangal'), null);
  assert.equal(legacyDevanagariFamily('NirmalaUI'), null);
  assert.equal(legacyDevanagariFamily('ArialMT'), null);
});

const WORDS: Array<[string, string]> = [
  ['dk;kZy;', 'कार्यालय'],
  ['ftyk', 'जिला'],
  ['mRrj izns\'k', 'उत्तर प्रदेश'],
  ['vkns\'k', 'आदेश'],
  ['fo|kFkhZ', 'विद्यार्थी'],
  ['/keZ', 'धर्म'],
  ['fLFkfr', 'स्थिति'],
  ['O;fDr', 'व्यक्ति'],
  ['f\'k{kk', 'शिक्षा'],
  ['vkSj', 'और'],
  ['gSa', 'हैं'],
  ['ugha', 'नहीं'],
  ['fy,', 'लिए'],
  ['bZ', 'ई'],
  ['vkfFkZd', 'आर्थिक'],
  ['eR;Z', 'मर्त्य'],
  ['Hkkjr ljdkj', 'भारत सरकार'],
  ['iz/kkuea=h', 'प्रधानमंत्री'],
  ['jk"Vªh;', 'राष्ट्रीय'],
  ['Kku', 'ज्ञान'],
  ['Jh', 'श्री'],
  ['fnYyh', 'दिल्ली'],
  ['U;k;ky;', 'न्यायालय'],
  ['egRoiw.kZ', 'महत्वपूर्ण'],
  ['i<+kbZ', 'पढ़ाई'],
  ['M‚DVj', 'डॉक्टर'],
  ['#i;s', 'रुपये'],
  ['o"kks±', 'वर्षों'],
  ['d`f"k', 'कृषि'],
  ['la[;k 25 gSA', 'संख्या 25 है।'],
  ['dksbZ', 'कोई'],
  ['fu.kZ;', 'निर्णय'],
  ['}kjk', 'द्वारा'],
  ['fo|ky;', 'विद्यालय'],
  ['fgUnh', 'हिन्दी'],
  ['dk;ZØe', 'कार्यक्रम'],
  // Typing slips that draw the same: a sign struck twice, the anusvara before its vowel sign.
  ['esas', 'में'],
  ['esasa', 'में'],
  ['fo"k;kas', 'विषयों'],
  ['okyksas', 'वालों'],
  // One code for the i-matra with an anusvara, a reph, or both; seen in All India Radio bulletins.
  ['Çlg', 'सिंह'],
  ['okÆ"kd', 'वार्षिक'],
  ['vÆir', 'अर्पित'],
  ['jsÇVXl', 'रेटिंग्स'],
  ['HkrÊ', 'भर्ती'],
  ['mŸkjk[k.M', 'उत्तराखण्ड'],
  ['çèkkuea=h', 'प्रधानमंत्री'],
  ['foÜofo|ky;', 'विश्वविद्यालय'],
  ['eè;kà', 'मध्याह्न'],
  ['Loh—fr', 'स्वीकृति'],
];

test('Kruti Dev codes become typed-order Unicode', () => {
  for (const [legacy, unicode] of WORDS) assert.equal(krutiDevToUnicode(legacy), unicode, legacy);
});

test('converted words are well-formed, and unknown codes are reported', () => {
  for (const [, unicode] of WORDS) for (const word of unicode.split(' ')) assert.ok(isWellFormedDevanagariWord(word), word);
  assert.equal(isWellFormedDevanagariWord('ाक'), false);
  assert.equal(isWellFormedDevanagariWord('क्ाि'), false);
  assert.deepEqual(krutiDevToUnicodeDetailed('dk©').unknown, ['©']);
  // Smart quotes: the double ones are the half sha; the single ones are a guess and never proven.
  assert.equal(krutiDevToUnicode('funsZ\u201dk'), 'निर्देश');
  assert.deepEqual(krutiDevToUnicodeDetailed('vk;q\u2019eku Hkkjr').uncertainWords, ['आयुष्मान']);
  assert.equal(convertLegacyDevanagariRun('vk;q\u2019eku', 'KrutiDev010')?.proven, false);
});

test('drawn order is put in typed order by whole cluster', () => {
  assert.equal(reorderDrawnDevanagari(`${DRAWN_PRE_BASE_I}स्थ`), 'स्थि');
  assert.equal(reorderDrawnDevanagari(`मत्य${DRAWN_REPH}`), 'मर्त्य');
  assert.equal(reorderDrawnDevanagari(`${DRAWN_PRE_BASE_I}वद्याथी${DRAWN_REPH}`), 'विद्यार्थी');
  assert.equal(reorderDrawnDevanagari(`कायो${DRAWN_REPH}ं`), 'कार्यों');
});

test('Kruti Dev text is told from English by its look', () => {
  assert.ok(krutiDevLikelihood('dk;kZy; ftyk vf/kdkjh ds vkns\'k ls ;g lwpuk tkjh dh xbZ gS') > 0.5);
  assert.ok(krutiDevLikelihood('The office of the district officer has issued this notice today') < 0.1);
  assert.ok(krutiDevLikelihood('Total amount payable (in Rs.) for A/C No. 123 is due on Monday') < 0.3);
});

test('a run is converted for Kruti Dev, refused for Chanakya, ignored for ordinary fonts', () => {
  assert.deepEqual(convertLegacyDevanagariRun('dk;kZy;', 'ABCDEE+Kruti Dev 010'), { family: 'krutidev', text: 'कार्यालय', proven: true, unknown: [] });
  assert.equal(convertLegacyDevanagariRun('abc', 'Chanakya')?.text, null);
  assert.equal(convertLegacyDevanagariRun('Hello world', 'ArialMT'), null);
  assert.equal(convertLegacyDevanagariRun('dk;kZy; ftyk vf/kdkjh ds vkns\'k ls', 'ABCDEE+F1')?.text, 'कार्यालय जिला अधिकारी के आदेश से');
});

test('Walkman-Chanakya: the hook, the whole dha, the half tra (NCERT textbook words)', () => {
  const WORDS: Array<[string, string]> = [
    ['osQ', 'के'], ['oqQN', 'कुछ'], ['fiQj', 'फिर'], ['iQly', 'फसल'], ['mlosQ', 'उसके'], ['oSQls', 'कैसे'], ['m¡Qps', 'ऊँचे'],
    ['vk\u201dkknh', 'आज़ादी'], ['u\u201dkj', 'नज़र'], ['\u00afitjs', 'पिंजरे'], ['fp\u00c9', 'चिह्न'], ['fp=k', 'चित्र'],
    ['fL=k;k¡', 'स्त्रियाँ'], ['lqfo/k,¡', 'सुविधाएँ'], ['izca/', 'प्रबंध'], ['ca/u', 'बंधन'], ['pwfM+;k¡', 'चूड़ियाँ'],
    ['D;k vkidks yxrk gS fd ekuo dh orZeku', 'क्या आपको लगता है कि मानव की वर्तमान'],
    ['fcozQh', 'बिक्री'], ['iV\u00f0h', 'पट्टी'], ['(le;)', '(समय)'], ['\u00afitjc\u00bc', 'पिंजरबद्ध'],
  ];
  for (const [legacy, unicode] of WORDS) assert.equal(walkmanChanakyaToUnicodeDetailed(legacy).text, unicode, legacy);
  assert.equal(convertLegacyDevanagariRun('osQ', 'PPEEAS+Walkman-Chanakya905Normal')?.text, 'के');
  // A hook with nothing to change leaves the word unproven.
  assert.equal(convertLegacyDevanagariRun('dQ', 'Walkman-Chanakya905Normal')?.proven, false);
});

test('typed words round-trip through legacy codes without relying on an ambiguous quote', () => {
  for (const [, text] of WORDS) {
    const codes = encodeLegacyDevanagari(text, 'krutidev');
    assert.ok(codes, text);
    assert.equal(krutiDevToUnicode(codes), text);
  }
  for (const text of ['के', 'फिर', 'बिक्री', 'चूड़ियाँ', 'सारे गाँव']) {
    const codes = encodeLegacyDevanagari(text, 'walkman-chanakya');
    assert.ok(codes, text);
    assert.equal(walkmanChanakyaToUnicodeDetailed(codes).text, text);
  }
  assert.equal(encodeLegacyDevanagari('कि', 'krutidev', new Set(['d'])), null);
  assert.equal(encodeLegacyDevanagari('ष', 'krutidev', new Set(['’', 'k'])), null);
  for (const text of ['ा', 'भारत🙂', 'abc', 'काि']) assert.equal(encodeLegacyDevanagari(text, 'krutidev'), null);
});

const legacyLine = (parts: string[], name: string) => {
  let x = 10;
  const items = parts.map((text, i) => {
    const start = x;
    x += text.length * 6;
    return { text, itemIndex: i, x: start, y: 90, width: x - start, fontSize: 12, fontKey: 'F' + i, angle: 0,
      blank: false, endsLine: i === parts.length - 1 };
  });
  const fonts = legacyPageFonts(items.flatMap(item => [...item.text].map(unicode => ({
    font: item.fontKey, unicode, code: unicode === '—' ? 115 : unicode.charCodeAt(0), width: 500,
  }))), key => ({ name, composite: key === 'F1' }));
  const blocks = buildTextBlocks(items, 0);
  readLegacyBlocks(blocks, fonts);
  return { block: blocks[0], fonts };
};

test('a Kruti Dev conjunct spanning simple and Identity-H fonts keeps every deletion target and original code', () => {
  const parts = ['Loh', '—', 'fr'];
  const { block, fonts } = legacyLine(parts, 'ABCDEE+Kruti Dev 010');
  assert.equal(block.text, 'स्वीकृति');
  assert.deepEqual(block.lines[0].runs.map(run => run.sourceText), parts);
  assert.ok(block.lines[0].runs.every(run => run.verifiedRedraw));
  const font = fonts.get('F0')!;
  assert.equal(legacyGlyphs('स्वीकृति', font)?.filter(g => g.composite)[0].code, 115);
  assert.equal(legacyGlyphs('कृति', font)?.map(g => g.code).join(), '115,102,114');
  assert.equal(legacyGlyphs('नया', font), null);
  assert.equal(legacyLine(['f', 'nu'], 'ABCDEE+DevLys 010').block.text, 'दिन');
  assert.equal(legacyLine(['fnu'], 'ABCDEE+Kruti Dev 020').fonts.size, 0);
});

test('a Walkman hook must complete a valid word before any of its runs can be saved', () => {
  const name = 'PPEEAS+Walkman-Chanakya905Normal';
  assert.equal(legacyLine(['os', 'Q'], name).block.text, 'के');
  for (const raw of [['d', 'Q'], ['osQ', '☃'], ['eq +', 'Ýr']]) {
    const { block } = legacyLine(raw, name);
    assert.ok(block.lines[0].runs.some(r => r.overprinted));
    assert.equal(block.text, raw.join(''));
  }
});

test('a legacy code with conflicting PDF glyphs cannot be reused, even after a repeat', () => {
  const fonts = legacyPageFonts([21, 22, 21].map(code => ({ code, font: 'F', unicode: 'd', width: 500 })),
    () => ({ name: 'Kruti Dev 010' }));
  assert.equal(legacyGlyphs('क', fonts.get('F')!), null);
});

test('a second edit recognises the legacy face only when the visible codes prove the entire logical line', () => {
  const { fonts } = legacyLine(['fnu'], 'ABCDEE+Kruti Dev 010');
  const read = (codes: string, offset = 0) => {
    const blocks = buildTextBlocks([{ itemIndex: 0, text: 'दिन', fontKey: 'Search', fontSize: 12, angle: 0,
      x: 81.384, y: 90, width: 18, endsLine: true, blank: false, sourcePdfRect: [81.384, 806.64, 99.384, 818.64] }], 0);
    const glyphs = [...codes, ...'दिन'].map((c, i) => ({
      font: i < 3 ? 'F0' : 'Search', unicode: i < 3 ? '\u00ad' : c, code: c.charCodeAt(0), op: i < 3 ? 1 : 2,
      x0: 81.384002 + 6 * (i % 3) + (i < 3 ? offset : 0), y0: 806.640015, x1: 87.384002 + 6 * (i % 3), y1: 806.640015,
      space: false, em: 12, dx: 1, dy: 0, invisible: i >= 3, width: 500,
    }));
    readLegacyBlocks(blocks, fonts, glyphs);
    return blocks[0].lines[0].runs[0].fontKey;
  };
  assert.equal(read('fnu'), 'F0');
  assert.equal(read('fuu'), 'Search');
  assert.equal(read('fnu', 1), 'Search');
});

test('a rejected group cannot teach codes to the writer', () => {
  const name = 'Walkman-Chanakya905';
  assert.equal(legacyLine(['d'], name + '1').fonts.size, 0);
  assert.equal(legacyLine(['d'], 'Walkman-Chanakya906').fonts.size, 0);
  assert.equal(convertLegacyDevanagariRun('Ýkal', name)?.proven, false);
  assert.equal(encodeLegacyDevanagari('फ्रांस', 'walkman-chanakya', new Set('Ýkal')), null);
  for (const fault of ['split', 'size', 'ink', 'absent', 'unknown']) {
    const blocks = buildTextBlocks(['d', fault === 'unknown' ? '©' : 'u'].map((text, i) => ({
      text, itemIndex: i, x: 10 + i * 6, y: 90, width: 6, fontSize: 12, fontKey: 'F' + i,
      angle: 0, blank: false, endsLine: i === 1,
    })), 0);
    const runs = blocks[0].lines[0].runs;
    if (fault === 'size') runs[1].fontSize++;
    if (fault === 'ink') { runs[0].sourceInks = ['#000000']; runs[1].sourceInks = ['#112233']; }
    const fonts = legacyPageFonts(runs.map(run => ({ font: run.fontKey, unicode: run.text,
      code: run.text.charCodeAt(0), width: 500 })), key => ({ name: fault === 'split' && key === 'F1' ? 'Arial' : name }));
    const font = fonts.get('F0')!;
    if (fault === 'absent') font.glyphs.delete('u');
    readLegacyBlocks(blocks, fonts);
    assert.equal(runs[0].overprinted, true, fault);
    assert.equal(legacyGlyphs('क', font), null, fault);
  }
});

test('an unavailable sign must not be replaced by a half form or the other rakar', () => {
  assert.equal(encodeLegacyDevanagari('ष', 'krutidev', new Set('‘’\"k')), '"k');
  for (const [text, subset] of [['प्र', 'Iji'], ['ट्र', 'Vz'], ['ग्र', 'xª'], ['क्', 'D'], ['महान्', 'egkU']]) {
    assert.equal(encodeLegacyDevanagari(text, 'krutidev', new Set(subset)), null, text);
  }
  const { fonts } = legacyLine(['izns\'k ç'], 'Kruti Dev 010');
  const font = fonts.get('F0')!;
  assert.deepEqual(legacyGlyphs('प्रदेश', font)?.map(g => g.code), [105, 122, 110, 115, 39, 107]);
  font.glyphs.delete('z');
  assert.equal(legacyGlyphs('प्रदेश', font), null);
});

// Independent fixtures in PDF drawing order. Supply only the indicated
// subset so aliases are exercised too. Half forms need a following base.
const commonCodes = `
da:कं b:इ c:ब d:क e:म fd:कि g:ह dh:की i:प j:र dk:का l:स m:उ
n:द o:व p:च dq:कु r:त ds:के t:ज u:न v:अ dw:कू x:ग y:ल dz:क्र
A:। B:ठ Cd:ब्क Dd:क्क Ed:म्क Fd:थ्क G:ळ Hd:भ्क Id:प्क J:श्र K:ज्ञ Ld:स्क M:ड
N:छ Od:व्क Pd:च्क Rd:त्क dS:कै Td:ज्क Ud:न्क V:ट dW:कॅ Xd:ग्क Yd:ल्क dZ:र्क
d\`:कृ d~:क् @:/ #:रु $:+ d%:कः ^:‘ &:- *:’ -:. _:ऋ d+:क़ [d:ख्क {d:क्ष्क ]:, }:द्व \\:?
|:द्य ;:य ::रू 'd:श्क "d:ष्क ,:ए <:ढ .d:ण्क >:झ ?d:घ्क
d‚:कॉ ƒ:१ „:२ …:३ †:४ ‡:५ ˆ:६ ‰:७ Š:८ ‹:९ å:० “d:श्क –:दृ —:कृ Ñ:कृ
™d:न्न्क é:न्न d¡:कँ ¥:ञ Vª:ट्र «d:त्र्क ³:ङ ºd:ह्क ¾:= ¿:{ À:} Þ:“ ß:” Á:प्र ç:प्र Ã:ई Ä:घ Å:ऊ
Æd:र्कि Çd:किं dÈ:कीं dÊ:र्की Ëd:ध्क èd:ध्क Ì:द्द í:द्द Í:ट्ट ê:ट्ट Î:ट्ठ ë:ट्ठ Ï:ड्ड ì:ड्ड
Ô:ड्ढ ï:ड्ढ Ò:भ VÓ:ट्य Bî:ठ्य Öd:झ्क ÷d:झ्क Ø:क्र Ùd:त्त्क Üd:श्क à:ह्न á:ह्य â:हृ ã:ह्म ä:क्त æ:द्र ô:क्क µ:- Ÿd:त्त्क
bZ:ई b±:ईं d±:र्कं
`;
const krutiCodes = `fl):सिद्ध Q:फ (:; ):द्ध =:त्र /d:ध्क ”d:श्क ¶d:फ्क ¸d:य्क ¼:( ½:) Éd:र्किं Ý:फ्र`;
const walkmanCodes = `fl¼:सिद्ध ½:) oQ:क iQ:फ mQ:ऊ /:ध =d:त्र्क ”d:ज़्क ¯d:किं É:ह्न ¸:” ¶:“ ¼:द्ध (:( ):) dð:क्ट iQzkal:फ्रांस`;
const wordsInOrder = `
iz:प्र xz:ग्र ?kz:घ्र Hkz:भ्र cz:ब्र dz:क्र ez:म्र lz:स्र oz:व्र tz:ज्र
Vªsu:ट्रेन Mªx:ड्रग Bª:ठ्र <ª:ढ्र Nª:छ्र jk"Vªh;:राष्ट्रीय
o~;oLFkk:व्यवस्था i~;kj:प्यार egku~:महान् vFkkZr~:अर्थात् u~]:न्, fLFkfr:स्थिति fnu:दिन
i<+kbZ:पढ़ाई pk¡n:चाँद la[;k:संख्या 2026:2026 „å„ˆ:२०२६
`;

test('the saved visible shows contain the expected PDF codes, independently of searchable Unicode', async () => {
  const { readFileSync } = await import('node:fs');
  const { PDFDocument, PDFArray, PDFRawStream, decodePDFRawStream, rgb } = await import('pdf-lib');
  const { DevanagariPdfWriter, loadDevanagariFonts } = await import('../../services/pdfDevanagari.ts');
  await loadDevanagariFonts(async id => readFileSync('assets/fonts/pdf-edit/' + id.replace(/(Regular|Bold)$/, '-$1.ttf')));
  for (const family of ['krutidev', 'walkman-chanakya'] as const) {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    const writer = new DevanagariPdfWriter(pdf);
    const name = family === 'krutidev' ? 'KrutiDev010' : 'Walkman-Chanakya905';
    // Identity-H makes each fixture's code unit its CID.
    page.node.newFontDictionary('Source', pdf.context.register(pdf.context.obj({
      Type: 'Font', Subtype: 'Type0', BaseFont: name, Encoding: 'Identity-H',
    })));
    const samples = [commonCodes, wordsInOrder, family === 'krutidev' ? krutiCodes + ' /kz:ध्र' : walkmanCodes + ' /z:ध्र'].join(' ').trim().split(/\s+/);
    const allCodes = new Set(samples.flatMap(pair => [...pair.slice(0, pair.lastIndexOf(':'))]));
    const glyphs = new Map([...allCodes].map(c => [c, { code: c.charCodeAt(0), width: 500, composite: true }]));
    const expected = [];
    for (const pair of samples) {
      const split = pair.lastIndexOf(':');
      const raw = pair.slice(0, split), text = pair.slice(split + 1);
      const legacy = { family, name, words: new Map(), provenCodes: new Set(raw), glyphs };
      // Some fixtures exercise reading/replay only. These signs have no
      // verified Walkman spelling, even if a PDF claims to contain them.
      if (family === 'walkman-chanakya' && /[$GW_~|‚ƒ„…†‡ˆ‰Š‹å“–—Ñ™é¥ª«³º¿ÀÞßÁçÃÄÅÆÇÈÊËÌíÍêÎëÏìÔïÒÓîÖ÷ØàáâãäæôŸ½ð]/u.test(raw)) {
        assert.equal(encodeLegacyDevanagari(text, family, legacy.provenCodes), null, pair);
        for (const word of raw.split(' ')) legacy.words.set(walkmanChanakyaToUnicodeDetailed(word).text, word);
      } else {
        assert.equal(encodeLegacyDevanagari(text, family, legacy.provenCodes), raw, family + ' ' + pair);
      }
      await writer.drawLine(page, [{ text, fontId: 'MuktaRegular', legacy, x: 1, y: 30, width: 50 }], 12, rgb(0, 0, 0), 0);
      expected.push([...raw].map(c => c.charCodeAt(0).toString(16).padStart(4, '0')).join(''));
    }
    writer.finish();
    const saved = await PDFDocument.load(await pdf.save());
    const contents = saved.getPage(0).node.Contents();
    assert.ok(contents instanceof PDFArray);
    const stream = Buffer.from(decodePDFRawStream(contents.lookup(0, PDFRawStream)).decode()).toString('latin1');
    const visible = [...stream.matchAll(/\/Legacy-\d+ [\d.]+ Tf\s*<([\da-f]+)> Tj/gi)].map(m => m[1].toLowerCase());
    assert.deepEqual(visible, expected);
    for (const code of ['‘', '’', 'Œ', 'ñ', '•', '·', '∙']) assert.equal(convertLegacyDevanagariRun(code, name)?.proven, false);
  }
});

test('a second edit keeps proven legacy words on either side of a Unicode fallback', () => {
  const { fonts } = legacyLine(['fnu '], 'Kruti Dev 010');
  const text = 'दिन ₹ दिन';
  const blocks = buildTextBlocks([{ itemIndex: 0, text, fontKey: 'Search', fontSize: 12, angle: 0,
    x: 50, y: 90, width: 54, endsLine: true, blank: false, sourcePdfRect: [50, 100, 104, 112] }], 0);
  const raw = 'fnu _ fnu';
  const glyphs = [...raw, ...text].map((char, i) => ({
    font: i < raw.length && char !== '_' ? 'F0' : 'Search', unicode: i < raw.length ? '\u00ad' : char,
    code: char.charCodeAt(0), op: i < raw.length ? 1 : 2, x0: 50 + 6 * (i % raw.length), y0: 100,
    x1: 56 + 6 * (i % raw.length), y1: 100, space: false, em: 12, dx: 1, dy: 0, invisible: i >= raw.length, width: 500,
  }));
  readLegacyBlocks(blocks, fonts, glyphs);
  assert.equal(blocks[0].lines[0].runs[0].fontKey, 'F0');
  assert.equal(legacyGlyphs('₹', fonts.get('F0')!), null);
});

test('Latin input uses the visible Unicode font glyphs instead of Remington codes', async () => {
  const { readFileSync } = await import('node:fs');
  const { PDFDocument, PDFArray, PDFRawStream, PDFName, PDFDict, decodePDFRawStream, rgb } = await import('pdf-lib');
  const { DevanagariPdfWriter, loadDevanagariFonts } = await import('../../services/pdfDevanagari.ts');
  const { default: fontkit } = await import('@pdf-lib/fontkit');
  await loadDevanagariFonts(async id => readFileSync('assets/fonts/pdf-edit/' + id.replace(/(Regular|Bold)$/, '-$1.ttf')));
  const { fonts } = legacyLine(['ABC'], 'Kruti Dev 010');
  const pdf = await PDFDocument.create();
  const writer = new DevanagariPdfWriter(pdf);
  const text = 'ABC';
  await writer.drawLine(pdf.addPage(), [{ text, fontId: 'MuktaRegular', legacy: fonts.get('F0'), x: 10, y: 10, width: 30 }], 12, rgb(0, 0, 0), 0);
  writer.finish();
  const saved = await PDFDocument.load(await pdf.save());
  const page = saved.getPage(0).node;
  const streams = page.Contents();
  assert.ok(streams instanceof PDFArray);
  const visible = Buffer.from(decodePDFRawStream(streams.lookup(0, PDFRawStream)).decode()).toString('latin1').split('EMC')[0];
  const font = page.Resources()!.lookup(PDFName.of('Font'), PDFDict).lookup(PDFName.of(visible.match(/\/(Mukta-\S+)/)![1]), PDFDict);
  const cid = font.lookup(PDFName.of('DescendantFonts'), PDFArray).lookup(0, PDFDict);
  const glyphMap = cid.lookup(PDFName.of('CIDToGIDMap'));
  assert.ok(glyphMap instanceof PDFRawStream);
  const map = Buffer.from(decodePDFRawStream(glyphMap).decode());
  const actual = [...visible.matchAll(/<([0-9a-f]{4})> Tj/gi)].map(m => map.readUInt16BE(2 * parseInt(m[1], 16)));
  const mukta = fontkit.create(readFileSync('assets/fonts/pdf-edit/Mukta-Regular.ttf'));
  assert.deepEqual(actual, [...text].map(c => mukta.glyphForCodePoint(c.charCodeAt(0)).id));
});

test('attached ya is only safe on round bases, even when it reads back identically', () => {
  for (const sign of ['Ó', 'î']) {
    for (const [word, codes] of [['व्यवस्था', 'o~;oLFkk'], ['प्यार', 'i~;kj'], ['द्रव्य', 'nzo~;']]) {
      const available = new Set(codes + sign);
      assert.equal(encodeLegacyDevanagari(word, 'krutidev', available), codes);
      available.delete('~');
      assert.equal(encodeLegacyDevanagari(word, 'krutidev', available), null);
    }
    for (const [base, code] of [...'टठडढदछह'].map((base, i) => [base, 'VBM<nNg'[i]])) {
      assert.equal(encodeLegacyDevanagari(base + '्य', 'krutidev', new Set(code + sign)), code + sign);
    }
  }
});

test('shra and tra need dedicated shapes, and stemless full letters need their own glyphs', () => {
  for (const [word, codes] of [['श्रीमती', "'kzherh"], ['स्त्री', 'Lrzh'], ['मंत्री', 'earzh'],
    ['फल', '¶ky'], ['कल', 'Dky'], ['हल', 'ºky']]) {
    assert.equal(encodeLegacyDevanagari(word, 'krutidev', new Set(codes)), null, word);
  }
  for (const [word, codes] of [['श्रीमती', 'Jherh'], ['स्त्री', 'L=h'], ['मंत्री', 'ea«kh']]) {
    assert.equal(encodeLegacyDevanagari(word, 'krutidev', new Set(codes)), codes);
  }
  assert.equal(encodeLegacyDevanagari('स्त्री', 'walkman-chanakya', new Set('L=kh')), 'L=kh');
  assert.equal(encodeLegacyDevanagari('स्टेशन', 'walkman-chanakya', new Set("lðs'ku")), null);
});

test('a legacy fallback uses the headline height for both advance and visible PDF size, and matches stroke weight', async () => {
  const { readFileSync } = await import('node:fs');
  const { PDFDocument, PDFArray, PDFRawStream, decodePDFRawStream, rgb } = await import('pdf-lib');
  const { DevanagariPdfWriter, loadDevanagariFonts, measureDevanagariText, legacyFallbackBold } = await import('../../services/pdfDevanagari.ts');
  await loadDevanagariFonts(async id => readFileSync('assets/fonts/pdf-edit/' + id.replace(/(Regular|Bold)$/, '-$1.ttf')));
  const legacy = legacyLine(['dk'], 'KrutiDev010').fonts.get('F0')!;
  // The two straight sides of the Dehradun vowel sign, in a 1000 em font.
  const commands = [[141,475], [141,0], [88,0], [88,475]].map((args, i) => ({ command: i ? 'lineTo' : 'moveTo', args }));
  legacy.stem = measureDevanagariStem({ unitsPerEm: 1000, glyphForCodePoint: () => ({
    id: 1, bbox: { maxY: 516 }, path: { commands },
  }) }, 3);
  assert.deepEqual(legacy.stem, { height: 0.516, weight: 53 / 516 });
  assert.equal(legacyFallbackBold(legacy, true), false);
  const fontId = 'MuktaRegular', text = 'शीघ्र';
  const width = measureDevanagariText(text, fontId, 12, legacy);
  assert.ok(Math.abs(width - measureDevanagariText(text, fontId, 12 * 516 / 630)) < 1e-6);
  assert.equal(measureDevanagariText('का', fontId, 12, legacy), 12);
  const pdf = await PDFDocument.create(), page = pdf.addPage();
  const writer = new DevanagariPdfWriter(pdf);
  await writer.drawLine(page, [{ text, fontId, legacy, x: 1, y: 30, width }], 12, rgb(0, 0, 0), 0);
  writer.finish();
  const contents = (await PDFDocument.load(await pdf.save())).getPage(0).node.Contents();
  assert.ok(contents instanceof PDFArray);
  const stream = Buffer.from(decodePDFRawStream(contents.lookup(0, PDFRawStream)).decode()).toString('latin1');
  assert.ok(Math.abs(Number(stream.match(/([\d.]+) Tf/)?.[1]) - 12 * 516 / 630) < 1e-6);
  legacy.stem.weight = 93 / 516;
  assert.equal(legacyFallbackBold(legacy, false), true);
});

test('the vowel-sign stem is measured from where a curve ends, not from its control points', () => {
  // A rounded top-left corner drawn as a cubic curve, then the straight left side down to the baseline.
  const commands = [
    { command: 'moveTo', args: [141, 475] },
    { command: 'lineTo', args: [100, 475] },
    { command: 'bezierCurveTo', args: [93, 475, 88, 470, 88, 463] },
    { command: 'lineTo', args: [88, 0] },
    { command: 'lineTo', args: [141, 0] },
    { command: 'closePath', args: [] },
  ];
  const stem = measureDevanagariStem({ unitsPerEm: 1000, glyphForCodePoint: () => ({ id: 1, bbox: { maxY: 475 }, path: { commands } }) }, 3);
  assert.ok(stem && Math.abs(stem.weight! - 53 / 475) < 1e-9, JSON.stringify(stem));
});
