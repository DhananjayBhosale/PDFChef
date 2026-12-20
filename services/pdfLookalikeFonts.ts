/**
 * Lookalike fonts for letters a PDF's own font cannot draw.
 *
 * A PDF usually carries only the letters its author used, so a word typed into it needs letters
 * the subset never had. Those are filled from the closest bundled font (OFL, Latin only; see
 * assets/fonts/pdf-edit/lookalike/README.md): the same family when the PDF names one we ship,
 * otherwise the one whose letter widths and proportions measure closest, in the same weight and
 * slant. `pdfFontRebuild.ts` then scales the fill to the PDF font's x-height.
 */

export type LookalikeClass = 'serif' | 'sans-serif' | 'monospace';

const FILES: Record<string, string> = {
  'ChefFillHumanist-Bold': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillHumanist-Bold.ttf', import.meta.url).href,
  'ChefFillHumanist-BoldItalic': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillHumanist-BoldItalic.ttf', import.meta.url).href,
  'ChefFillHumanist-Italic': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillHumanist-Italic.ttf', import.meta.url).href,
  'ChefFillHumanist-Regular': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillHumanist-Regular.ttf', import.meta.url).href,
  'ChefFillMono-Bold': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillMono-Bold.ttf', import.meta.url).href,
  'ChefFillMono-BoldItalic': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillMono-BoldItalic.ttf', import.meta.url).href,
  'ChefFillMono-Italic': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillMono-Italic.ttf', import.meta.url).href,
  'ChefFillMono-Regular': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillMono-Regular.ttf', import.meta.url).href,
  'ChefFillOffice-Bold': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillOffice-Bold.ttf', import.meta.url).href,
  'ChefFillOffice-BoldItalic': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillOffice-BoldItalic.ttf', import.meta.url).href,
  'ChefFillOffice-Italic': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillOffice-Italic.ttf', import.meta.url).href,
  'ChefFillOffice-Regular': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillOffice-Regular.ttf', import.meta.url).href,
  'ChefFillSans-Bold': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillSans-Bold.ttf', import.meta.url).href,
  'ChefFillSans-BoldItalic': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillSans-BoldItalic.ttf', import.meta.url).href,
  'ChefFillSans-Italic': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillSans-Italic.ttf', import.meta.url).href,
  'ChefFillSans-Regular': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillSans-Regular.ttf', import.meta.url).href,
  'ChefFillSerif-Bold': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillSerif-Bold.ttf', import.meta.url).href,
  'ChefFillSerif-BoldItalic': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillSerif-BoldItalic.ttf', import.meta.url).href,
  'ChefFillSerif-Italic': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillSerif-Italic.ttf', import.meta.url).href,
  'ChefFillSerif-Regular': new URL('../assets/fonts/pdf-edit/lookalike/ChefFillSerif-Regular.ttf', import.meta.url).href,
  'Inter-Bold': new URL('../assets/fonts/pdf-edit/lookalike/Inter-Bold.ttf', import.meta.url).href,
  'Inter-BoldItalic': new URL('../assets/fonts/pdf-edit/lookalike/Inter-BoldItalic.ttf', import.meta.url).href,
  'Inter-ExtraLight': new URL('../assets/fonts/pdf-edit/lookalike/Inter-ExtraLight.ttf', import.meta.url).href,
  'Inter-Italic': new URL('../assets/fonts/pdf-edit/lookalike/Inter-Italic.ttf', import.meta.url).href,
  'Inter-Light': new URL('../assets/fonts/pdf-edit/lookalike/Inter-Light.ttf', import.meta.url).href,
  'Inter-Medium': new URL('../assets/fonts/pdf-edit/lookalike/Inter-Medium.ttf', import.meta.url).href,
  'Inter-Regular': new URL('../assets/fonts/pdf-edit/lookalike/Inter-Regular.ttf', import.meta.url).href,
  'Inter-SemiBold': new URL('../assets/fonts/pdf-edit/lookalike/Inter-SemiBold.ttf', import.meta.url).href,
  'Inter-Thin': new URL('../assets/fonts/pdf-edit/lookalike/Inter-Thin.ttf', import.meta.url).href,
  'Montserrat-Bold': new URL('../assets/fonts/pdf-edit/lookalike/Montserrat-Bold.ttf', import.meta.url).href,
  'Montserrat-BoldItalic': new URL('../assets/fonts/pdf-edit/lookalike/Montserrat-BoldItalic.ttf', import.meta.url).href,
  'Montserrat-ExtraLight': new URL('../assets/fonts/pdf-edit/lookalike/Montserrat-ExtraLight.ttf', import.meta.url).href,
  'Montserrat-Italic': new URL('../assets/fonts/pdf-edit/lookalike/Montserrat-Italic.ttf', import.meta.url).href,
  'Montserrat-Light': new URL('../assets/fonts/pdf-edit/lookalike/Montserrat-Light.ttf', import.meta.url).href,
  'Montserrat-Medium': new URL('../assets/fonts/pdf-edit/lookalike/Montserrat-Medium.ttf', import.meta.url).href,
  'Montserrat-Regular': new URL('../assets/fonts/pdf-edit/lookalike/Montserrat-Regular.ttf', import.meta.url).href,
  'Montserrat-SemiBold': new URL('../assets/fonts/pdf-edit/lookalike/Montserrat-SemiBold.ttf', import.meta.url).href,
  'Montserrat-Thin': new URL('../assets/fonts/pdf-edit/lookalike/Montserrat-Thin.ttf', import.meta.url).href,
  'NotoSans-Bold': new URL('../assets/fonts/pdf-edit/lookalike/NotoSans-Bold.ttf', import.meta.url).href,
  'NotoSans-BoldItalic': new URL('../assets/fonts/pdf-edit/lookalike/NotoSans-BoldItalic.ttf', import.meta.url).href,
  'NotoSans-ExtraLight': new URL('../assets/fonts/pdf-edit/lookalike/NotoSans-ExtraLight.ttf', import.meta.url).href,
  'NotoSans-Italic': new URL('../assets/fonts/pdf-edit/lookalike/NotoSans-Italic.ttf', import.meta.url).href,
  'NotoSans-Light': new URL('../assets/fonts/pdf-edit/lookalike/NotoSans-Light.ttf', import.meta.url).href,
  'NotoSans-Medium': new URL('../assets/fonts/pdf-edit/lookalike/NotoSans-Medium.ttf', import.meta.url).href,
  'NotoSans-Regular': new URL('../assets/fonts/pdf-edit/lookalike/NotoSans-Regular.ttf', import.meta.url).href,
  'NotoSans-SemiBold': new URL('../assets/fonts/pdf-edit/lookalike/NotoSans-SemiBold.ttf', import.meta.url).href,
  'NotoSans-Thin': new URL('../assets/fonts/pdf-edit/lookalike/NotoSans-Thin.ttf', import.meta.url).href,
  'NotoSerif-Bold': new URL('../assets/fonts/pdf-edit/lookalike/NotoSerif-Bold.ttf', import.meta.url).href,
  'NotoSerif-BoldItalic': new URL('../assets/fonts/pdf-edit/lookalike/NotoSerif-BoldItalic.ttf', import.meta.url).href,
  'NotoSerif-Italic': new URL('../assets/fonts/pdf-edit/lookalike/NotoSerif-Italic.ttf', import.meta.url).href,
  'NotoSerif-Regular': new URL('../assets/fonts/pdf-edit/lookalike/NotoSerif-Regular.ttf', import.meta.url).href,
  'OpenSans-Bold': new URL('../assets/fonts/pdf-edit/lookalike/OpenSans-Bold.ttf', import.meta.url).href,
  'OpenSans-BoldItalic': new URL('../assets/fonts/pdf-edit/lookalike/OpenSans-BoldItalic.ttf', import.meta.url).href,
  'OpenSans-Italic': new URL('../assets/fonts/pdf-edit/lookalike/OpenSans-Italic.ttf', import.meta.url).href,
  'OpenSans-Light': new URL('../assets/fonts/pdf-edit/lookalike/OpenSans-Light.ttf', import.meta.url).href,
  'OpenSans-Regular': new URL('../assets/fonts/pdf-edit/lookalike/OpenSans-Regular.ttf', import.meta.url).href,
  'OpenSans-SemiBold': new URL('../assets/fonts/pdf-edit/lookalike/OpenSans-SemiBold.ttf', import.meta.url).href,
  'Poppins-Bold': new URL('../assets/fonts/pdf-edit/lookalike/Poppins-Bold.ttf', import.meta.url).href,
  'Poppins-BoldItalic': new URL('../assets/fonts/pdf-edit/lookalike/Poppins-BoldItalic.ttf', import.meta.url).href,
  'Poppins-Italic': new URL('../assets/fonts/pdf-edit/lookalike/Poppins-Italic.ttf', import.meta.url).href,
  'Poppins-Regular': new URL('../assets/fonts/pdf-edit/lookalike/Poppins-Regular.ttf', import.meta.url).href,
  'Roboto-Bold': new URL('../assets/fonts/pdf-edit/lookalike/Roboto-Bold.ttf', import.meta.url).href,
  'Roboto-BoldItalic': new URL('../assets/fonts/pdf-edit/lookalike/Roboto-BoldItalic.ttf', import.meta.url).href,
  'Roboto-Italic': new URL('../assets/fonts/pdf-edit/lookalike/Roboto-Italic.ttf', import.meta.url).href,
  'Roboto-Light': new URL('../assets/fonts/pdf-edit/lookalike/Roboto-Light.ttf', import.meta.url).href,
  'Roboto-Medium': new URL('../assets/fonts/pdf-edit/lookalike/Roboto-Medium.ttf', import.meta.url).href,
  'Roboto-Regular': new URL('../assets/fonts/pdf-edit/lookalike/Roboto-Regular.ttf', import.meta.url).href,
  'Roboto-Thin': new URL('../assets/fonts/pdf-edit/lookalike/Roboto-Thin.ttf', import.meta.url).href,
};

type Family = { name: string; klass: LookalikeClass; names?: RegExp };

/** Families matched by the PDF font's own name first, then by class. */
const FAMILIES: Family[] = [
  { name: 'Inter', klass: 'sans-serif', names: /^inter(?!state)/ },
  { name: 'Roboto', klass: 'sans-serif', names: /^roboto(?!mono|slab|serif)/ },
  { name: 'OpenSans', klass: 'sans-serif', names: /^opensans/ },
  { name: 'Montserrat', klass: 'sans-serif', names: /^montserrat/ },
  { name: 'NotoSans', klass: 'sans-serif', names: /^notosans(?!mono|devanagari|cjk|arabic|hebrew|thai)/ },
  { name: 'NotoSerif', klass: 'serif', names: /^notoserif(?!devanagari|cjk)/ },
  { name: 'Poppins', klass: 'sans-serif', names: /^poppins/ },
  { name: 'ChefFillHumanist', klass: 'sans-serif', names: /^lato/ },
  { name: 'ChefFillOffice', klass: 'sans-serif', names: /^(calibri|carlito)/ },
  { name: 'ChefFillSans', klass: 'sans-serif', names: /^(arial|helvetica|liberationsans|arimo|nimbussan|swiss|freesans)/ },
  { name: 'ChefFillSerif', klass: 'serif', names: /^(times|liberationserif|tinos|nimbusrom|nimbusroman|freeserif|dutch|cmr|cmbx|cmti|cmsl|lmroman|sfrm|sfbx|sfti)/ },
  { name: 'ChefFillMono', klass: 'monospace', names: /^(courier|liberationmono|cousine|nimbusmon|freemono|cmtt|lmmono|sftt|consolas|menlo|dejavusansmono)/ },
];

/**
 * Lowercase a–z advances and cap height, each divided by the font's x-height, for the regular
 * face of each family. Measured from the bundled files.
 */
const METRICS: Record<string, { capRatio: number; widths: number[] }> = {"ChefFillHumanist":{"capRatio":1.415,"widths":[0.981,1.106,0.943,1.106,1.042,0.692,1.027,1.102,0.474,0.474,1.003,0.466,1.624,1.102,1.119,1.107,1.106,0.719,0.855,0.708,1.101,1.019,1.551,0.983,1.018,0.892]},"ChefFillMono":{"capRatio":1.247,"widths":[1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136,1.136]},"ChefFillOffice":{"capRatio":1.344,"widths":[1.003,1.1,0.885,1.1,1.042,0.639,0.986,1.1,0.481,0.501,0.952,0.481,1.673,1.1,1.104,1.1,1.1,0.73,0.819,0.701,1.1,0.946,1.497,0.907,0.948,0.827]},"ChefFillSans":{"capRatio":1.302,"widths":[1.053,1.053,0.946,1.053,1.053,0.526,1.053,1.053,0.421,0.421,0.946,0.421,1.577,1.053,1.053,1.053,1.053,0.63,0.946,0.526,1.053,0.946,1.367,0.946,0.946,0.946]},"ChefFillSerif":{"capRatio":1.427,"widths":[0.967,1.089,0.967,1.089,0.967,0.726,1.089,1.089,0.605,0.605,1.089,0.605,1.695,1.089,1.089,1.089,1.089,0.726,0.848,0.605,1.089,1.089,1.573,1.089,1.089,0.967]},"Inter":{"capRatio":1.333,"widths":[1.029,1.122,1.047,1.122,1.068,0.678,1.123,1.083,0.444,0.444,1.005,0.444,1.605,1.082,1.098,1.122,1.122,0.69,0.967,0.599,1.083,1.03,1.499,1,1.03,1.012]},"Montserrat":{"capRatio":1.333,"widths":[1.124,1.291,1.072,1.291,1.15,0.646,1.305,1.288,0.512,0.522,1.139,0.512,2.021,1.288,1.194,1.291,1.291,0.764,0.93,0.773,1.28,1.032,1.674,1.017,1.032,0.973]},"NotoSans":{"capRatio":1.332,"widths":[1.047,1.147,0.896,1.147,1.052,0.642,1.147,1.153,0.481,0.481,0.996,0.481,1.744,1.153,1.129,1.147,1.147,0.771,0.894,0.674,1.153,0.948,1.466,0.987,0.951,0.877]},"NotoSerif":{"capRatio":1.332,"widths":[1.05,1.146,0.918,1.146,0.998,0.688,1.004,1.185,0.597,0.56,1.091,0.578,1.763,1.203,1.076,1.146,1.146,0.879,0.841,0.657,1.185,1.08,1.608,1.078,1.054,0.953]},"OpenSans":{"capRatio":1.334,"widths":[1.038,1.143,0.895,1.143,1.049,0.629,1.015,1.146,0.472,0.472,0.982,0.472,1.73,1.146,1.124,1.143,1.143,0.764,0.891,0.666,1.146,0.933,1.448,0.978,0.936,0.876]},"Poppins":{"capRatio":1.272,"widths":[1.234,1.234,1.108,1.234,1.131,0.6,1.234,1.168,0.449,0.453,0.94,0.449,1.88,1.168,1.168,1.234,1.234,0.681,0.953,0.664,1.168,1.024,1.496,0.874,1.027,0.83]},"Roboto":{"capRatio":1.346,"widths":[1.03,1.063,0.991,1.067,1.004,0.658,1.063,1.043,0.46,0.453,0.959,0.46,1.66,1.045,1.079,1.063,1.076,0.641,0.977,0.619,1.043,0.917,1.422,0.939,0.896,0.939]}};

/** What the PDF font is known to look like, read from its own outlines where it has them. */
export interface LookalikeTarget {
  /** PostScript name, with or without a subset prefix. */
  psName: string;
  klass: LookalikeClass;
  bold: boolean;
  italic: boolean;
  /** Advance of each of a–z in units of x-height, or null where the font has no ink for it. */
  widths?: Array<number | null>;
  capRatio?: number | null;
  /** Upright stem thickness as a share of cap height (`stemRatio`), the measured weight. */
  stem?: number | null;
}

const squash = (name: string) => name.replace(/^[A-Z]{6}\+/, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Weight from the name's style words, which subsets keep even when their flags do not. */
export const weightFromName = (psName: string, bold: boolean) => {
  const name = squash(psName);
  if (/thin|hairline/.test(name)) return 100;
  if (/extralight|ultralight/.test(name)) return 200;
  if (/light/.test(name) && !/bold/.test(name)) return 300;
  if (/semibold|demibold|demi/.test(name)) return 600;
  if (/extrabold|ultrabold|heavy|black/.test(name)) return 800;
  if (/bold|medi$|^(cm|sf|lm)bx/.test(name) || bold) return 700;
  if (/medium/.test(name)) return 500;
  return 400;
};

const STYLE_WEIGHTS: Record<string, number> = {
  Thin: 100, ExtraLight: 200, Light: 300, Regular: 400, Medium: 500, SemiBold: 600, Bold: 700,
};

/** Stem thickness over cap height of each bundled file, measured with `stemRatio`. */
const STEMS: Record<string, number> = {"ChefFillHumanist-Bold":0.186,"ChefFillHumanist-BoldItalic":0.1792,"ChefFillHumanist-Italic":0.1306,"ChefFillHumanist-Regular":0.1347,"ChefFillMono-Bold":0.2187,"ChefFillMono-BoldItalic":0.2186,"ChefFillMono-Italic":0.1415,"ChefFillMono-Regular":0.1416,"ChefFillOffice-Bold":0.198,"ChefFillOffice-BoldItalic":0.191,"ChefFillOffice-Italic":0.1343,"ChefFillOffice-Regular":0.1385,"ChefFillSans-Bold":0.2094,"ChefFillSans-BoldItalic":0.2093,"ChefFillSans-Italic":0.1354,"ChefFillSans-Regular":0.1356,"ChefFillSerif-Bold":0.2349,"ChefFillSerif-BoldItalic":0.22,"ChefFillSerif-Italic":0.1439,"ChefFillSerif-Regular":0.1439,"Inter-Bold":0.2047,"Inter-BoldItalic":0.2047,"Inter-ExtraLight":0.0631,"Inter-Italic":0.1275,"Inter-Light":0.0953,"Inter-Medium":0.153,"Inter-Regular":0.1275,"Inter-SemiBold":0.1792,"Inter-Thin":0.0309,"Montserrat-Bold":0.2314,"Montserrat-BoldItalic":0.2323,"Montserrat-ExtraLight":0.0486,"Montserrat-Italic":0.1043,"Montserrat-Light":0.0729,"Montserrat-Medium":0.1429,"Montserrat-Regular":0.1057,"Montserrat-SemiBold":0.1857,"Montserrat-Thin":0.0286,"NotoSans-Bold":0.2115,"NotoSans-BoldItalic":0.2094,"NotoSans-ExtraLight":0.0546,"NotoSans-Italic":0.1239,"NotoSans-Light":0.0812,"NotoSans-Medium":0.1513,"NotoSans-Regular":0.1261,"NotoSans-SemiBold":0.1793,"NotoSans-Thin":0.0364,"NotoSerif-Bold":0.2227,"NotoSerif-BoldItalic":0.2201,"NotoSerif-Italic":0.1412,"NotoSerif-Regular":0.1415,"OpenSans-Bold":0.212,"OpenSans-BoldItalic":0.2086,"OpenSans-Italic":0.1145,"OpenSans-Light":0.0705,"OpenSans-Regular":0.1163,"OpenSans-SemiBold":0.1642,"Poppins-Bold":0.2436,"Poppins-BoldItalic":0.2436,"Poppins-Italic":0.1306,"Poppins-Regular":0.1306,"Roboto-Bold":0.2054,"Roboto-BoldItalic":0.2009,"Roboto-Italic":0.1291,"Roboto-Light":0.0845,"Roboto-Medium":0.1724,"Roboto-Regular":0.1326,"Roboto-Thin":0.0371};

/**
 * The bundled file for a family in the same slant and the nearest weight: measured from the PDF
 * font's stems when it has them, because a PDF's font name often does not match its weight.
 */
const fileFor = (family: string, weight: number, italic: boolean, stem?: number | null) => {
  const slanted = (name: string) => /Italic$/.test(name);
  const own = Object.keys(FILES).filter((name) => name.startsWith(`${family}-`) && slanted(name) === italic);
  if (stem && stem > 0) {
    const measured = own.filter((name) => STEMS[name] > 0);
    if (measured.length) {
      return measured.reduce((best, name) => (
        Math.abs(Math.log(STEMS[name] / stem)) < Math.abs(Math.log(STEMS[best] / stem)) ? name : best));
    }
  }
  if (italic) {
    const name = weight >= 600 ? `${family}-BoldItalic` : `${family}-Italic`;
    if (FILES[name]) return name;
  }
  const options = Object.entries(STYLE_WEIGHTS).filter(([style]) => FILES[`${family}-${style}`]);
  options.sort(([, first], [, second]) => Math.abs(first - weight) - Math.abs(second - weight));
  return `${family}-${options[0][0]}`;
};

/** How different two fonts' letter shapes are; lower is closer. */
const distance = (target: LookalikeTarget, family: string) => {
  const metrics = METRICS[family];
  if (!metrics || !target.widths) return Infinity;
  let sum = 0;
  let count = 0;
  target.widths.forEach((width, index) => {
    if (!width || !(width > 0)) return;
    sum += Math.abs(Math.log(width / metrics.widths[index]));
    count += 1;
  });
  if (count < 3) return Infinity;
  const cap = target.capRatio && target.capRatio > 0 ? Math.abs(Math.log(target.capRatio / metrics.capRatio)) : 0;
  return sum / count + cap;
};

/**
 * Choose the bundled file that fills letters for a PDF font: the same family by name, else the
 * measured closest family of the same class, else the class's metric-compatible default.
 */
export const chooseLookalike = (target: LookalikeTarget): string => {
  const weight = weightFromName(target.psName, target.bold);
  const name = squash(target.psName);
  // A PDF saved here can carry our renamed stand-in as its next subset.
  const byName = FAMILIES.find((family) => family.names?.test(name)
    || (family.name.startsWith('ChefFill') && name.startsWith(family.name.toLowerCase())));
  if (byName) return fileFor(byName.name, weight, target.italic, target.stem);
  const candidates = FAMILIES.filter((family) => family.klass === target.klass);
  const scored = candidates
    .map((family) => ({ family: family.name, score: distance(target, family.name) }))
    .filter((entry) => Number.isFinite(entry.score))
    .sort((first, second) => first.score - second.score);
  const fallback = target.klass === 'serif' ? 'ChefFillSerif' : target.klass === 'monospace' ? 'ChefFillMono' : 'ChefFillSans';
  return fileFor(scored[0]?.family ?? fallback, weight, target.italic, target.stem);
};

export const lookalikeFileUrl = (file: string) => FILES[file];

const cache = new Map<string, Promise<Uint8Array>>();

/** The bytes of a bundled lookalike, fetched once. */
export const loadLookalikeBytes = (
  file: string,
  readBytes: (url: string) => Promise<Uint8Array> = async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load font (${response.status})`);
    return new Uint8Array(await response.arrayBuffer());
  },
): Promise<Uint8Array> => {
  let request = cache.get(file);
  if (!request) {
    const url = FILES[file];
    request = url ? readBytes(url) : Promise.reject(new Error(`Unknown font ${file}`));
    request.catch(() => cache.delete(file));
    cache.set(file, request);
  }
  return request;
};
