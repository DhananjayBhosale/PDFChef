const ORIGIN = "https://pdfchef.dhananjaytech.app";
const WEB_ANALYTICS_SCRIPT_ORIGIN = "https://static.cloudflareinsights.com";
const WEB_ANALYTICS_CONNECT_ORIGIN = "https://cloudflareinsights.com";

const defaultMeta = {
  title: "PDF Chef - Private PDF Tools",
  description: "Merge, split, compress, edit and sign PDFs on your own device. No uploads, no account. On the web, Android and iPhone.",
};

// The link-preview image for every page of both builds (the old build's page still names the
// 1024x500 one). Change ?v= with the image, so apps that cache it by address fetch the new one.
const SHARE_IMAGE = {
  url: `${ORIGIN}/og-image.png?v=2`,
  width: "1200",
  height: "630",
  alt: "PDF Chef, made by Dhananjay_tech: the best private PDF tools. Files stay on your device. Merge, Split, Compress, Edit, Sign and Protect",
};

const routeMeta = {
  "/": defaultMeta,
  "/view": {
    title: "View PDF Online | PDF Chef",
    description: "Open and view PDFs privately in PDF Chef, then send the current file into editing, signing, compression, and other tools.",
  },
  "/compress": {
    title: "Compress PDF - Reduce File Size Online | PDF Chef",
    description: "Reduce PDF size with browser-based compression and readability preview controls. Private and client-side.",
  },
  "/merge": {
    title: "Merge PDF Files Online - Free & Private | PDF Chef",
    description: "Combine multiple PDFs into one document instantly with local processing. No upload required.",
  },
  "/split": {
    title: "Split PDF Pages - Extract & Separate Online | PDF Chef",
    description: "Split PDFs by selected pages, all pages, or by custom page groups, fully in-browser.",
  },
  "/edit": {
    title: "Edit PDF - Fill Form Fields and Add Text | PDF Chef",
    description: "Fill detected PDF form fields or place text overlays on a page, then save the updated document privately on your device.",
  },
  "/pdf-to-jpg": {
    title: "PDF to JPG Converter - Export Pages to Images | PDF Chef",
    description: "Convert PDF pages to JPG, PNG, or WebP images with live quality and DPI controls.",
  },
  "/pdf-to-word": {
    title: "PDF to Word - Export PDF Text to DOCX | PDF Chef",
    description: "Convert the searchable text layer of a PDF into a .docx file in your browser. No upload, no account.",
  },
  "/word-to-pdf": {
    title: "Word to PDF - Convert DOCX Locally | PDF Chef",
    description: "Convert text from .docx Word files into PDF pages entirely in your browser. No upload or account.",
  },
  "/excel-to-pdf": {
    title: "Excel to PDF - Convert XLSX, XLS and CSV on your device | PDF Chef",
    description: "Turn Excel and CSV spreadsheets into PDF pages in your browser. Every sheet is fitted to the page width, and your file never leaves your device.",
  },
  "/powerpoint-to-pdf": {
    title: "PowerPoint to PDF - Convert PPTX Locally | PDF Chef",
    description: "Render .pptx slides to PDF at their native aspect ratio with local browser processing.",
  },
  "/make-fillable": {
    title: "Make PDF Fillable - Form Field Detection | PDF Chef",
    description: "Suggest, draw, review, and export real fillable PDF fields locally in your browser.",
  },
  "/image-to-pdf": {
    title: "JPG to PDF Converter - Create PDFs from Images | PDF Chef",
    description: "Create PDFs from images with drag-and-drop layout controls and local export.",
  },
  "/make-pdf": {
    title: "Create PDF from Photos - Camera or Gallery | PDF Chef",
    description: "Capture or import photos and build a scanned PDF directly in your browser.",
  },
  "/sign": {
    title: "Sign PDF - Add Signature Image | PDF Chef",
    description: "Draw or upload your signature, place it on pages, and export a signed PDF locally.",
  },
  "/verify-signatures": {
    noindex: true,
    title: "Verify PDF Signatures | PDF Chef",
    description: "Check PDF digital signatures, signer trust and certificate details offline on your device.",
  },
  "/delete-pages": {
    title: "Delete PDF Pages - Remove Unwanted Pages | PDF Chef",
    description: "Select and remove PDF pages visually with thumbnail previews and instant export.",
  },
  "/reorder": {
    title: "Reorder PDF Pages - Drag and Drop Sort | PDF Chef",
    description: "Rearrange PDF pages with drag-and-drop ordering and page-level previews.",
  },
  "/rotate": {
    title: "Rotate PDF Pages - Batch Page Rotation | PDF Chef",
    description: "Rotate selected or all PDF pages by 90-degree increments and download the updated file.",
  },
  "/protect": {
    title: "Protect PDF with Password | PDF Chef",
    description: "Encrypt PDF documents with a password locally and keep your files private.",
  },
  "/unlock": {
    title: "Unlock PDF - Remove Password | PDF Chef",
    description: "Decrypt password-protected PDFs locally after entering the correct password.",
  },
  "/extract": {
    title: "Extract PDF Pages - Export Selected Pages | PDF Chef",
    description: "Choose exact pages and export them into a new PDF file with local-only processing.",
  },
  "/metadata": {
    title: "PDF Metadata Editor - Title, Author, Keywords | PDF Chef",
    description: "View and update PDF metadata fields like title, author, subject, and keywords.",
  },
  "/flatten": {
    title: "Flatten PDF Forms - Lock Form Fields | PDF Chef",
    description: "Flatten PDF form fields into page content.",
  },
  "/compare": {
    title: "Compare PDF Files - Multi-page Comparison Report | PDF Chef",
    description: "Compare two PDFs page by page and export a detailed text comparison report.",
  },
  "/ocr": {
    title: "OCR PDF - Extract Text Layer or Run OCR | PDF Chef",
    description: "Extract text from PDF text layers or run OCR on image-based pages directly in-browser.",
  },
  "/watermark": {
    title: "Watermark PDF - Add Custom Text Watermark | PDF Chef",
    description: "Apply text watermarks with custom size, opacity, color, and rotation.",
  },
  "/page-numbers": {
    title: "Add Page Numbers to PDF | PDF Chef",
    description: "Add custom page numbering with flexible format, position, and page range controls.",
  },
  "/repair": {
    title: "Repair PDF - Re-save for Compatibility | PDF Chef",
    description: "Rebuild and re-save PDFs to improve compatibility with strict PDF readers.",
  },
  "/crop": {
    title: "Crop PDF - Trim Page Margins | PDF Chef",
    description: "Crop PDF page margins privately in your browser by applying a new crop box.",
  },
  "/id-card": {
    title: "ID Card Front and Back on One Page | PDF Chef",
    description: "Put the front and back of an ID card on one A4 or Letter page at real card size, in your browser. Nothing is uploaded.",
  },
  "/convert-image": {
    title: "Convert and Compress Images - JPG, PNG, WebP | PDF Chef",
    description: "Convert pictures between JPG, PNG and WebP, compress JPG photos and resize them in your browser. Nothing is uploaded.",
  },
  "/header-footer": {
    title: "Add Header and Footer to PDF | PDF Chef",
    description: "Add repeated header and footer text with page numbering tokens directly in your browser.",
  },
  "/remove-metadata": {
    title: "Remove PDF Metadata | PDF Chef",
    description: "Strip title, author, dates, viewer preferences, and hidden metadata from PDFs locally.",
  },
  "/remove-annotations": {
    title: "Remove PDF Annotations | PDF Chef",
    description: "Remove comments, annotations, markup, and page-level actions from PDF files without uploading.",
  },
  "/remove-blank-pages": {
    title: "Remove Blank Pages from PDF | PDF Chef",
    description: "Detect mostly empty PDF pages and export a cleaned copy with local processing.",
  },
  "/extract-images": {
    title: "Extract Images from PDF | PDF Chef",
    description: "Find embedded images in PDF files and download them as JPEG or PNG files in a ZIP archive.",
  },
  "/sanitize": {
    title: "Sanitize PDF - Clean Hidden Data | PDF Chef",
    description: "Clean metadata and annotations from PDFs in one privacy-focused browser pass.",
  },
  "/batch": {
    title: "Batch PDF Processing - Private Bulk Tools | PDF Chef",
    description: "Run compression, conversion, security, metadata, page, and repair operations across several PDFs locally.",
  },
  "/invoice": {
    title: "Free Invoice Maker - Create an Invoice PDF | PDF Chef",
    description: "Make a professional invoice PDF in your browser. Add your logo, color and tax, and nothing is uploaded.",
  },
  "/receipt": {
    title: "Free Receipt Maker - Create a Receipt PDF | PDF Chef",
    description: "Make a receipt PDF that proves a payment was made. Add your logo and color, entirely on your device.",
  },
  "/quote": {
    title: "Free Quote Maker - Create a Quote or Estimate PDF | PDF Chef",
    description: "Make a quote or estimate PDF for a job. Add your logo, color and tax, with nothing uploaded anywhere.",
  },
  // A personal, device-local list. There is nothing here for a searcher, and
  // /history is the same screen under an older path.
  "/recent": {
    noindex: true,
    title: "Local Output History | PDF Chef",
    description: "Re-download and manage PDF Chef outputs stored only in this browser.",
  },
  "/history": {
    noindex: true,
    canonical: "/recent",
    title: "Local Output History | PDF Chef",
    description: "Re-download and manage PDF Chef outputs stored only in this browser.",
  },
  "/settings": {
    noindex: true,
    title: "Settings | PDF Chef",
    description: "Control local history, download behavior, and large-file safety preferences for PDF Chef.",
  },
  "/help": {
    title: "PDF Chef Help - Frequently Asked Questions",
    description: "Answers about PDF Chef: whether files are uploaded, how compression affects quality, offline use, merging and splitting limits, and where results are kept.",
  },
  "/privacy": {
    title: "Privacy Policy | PDF Chef",
    description: "Read the PDF Chef privacy policy for the Android app and web app.",
  },
  "/privacy-policy": {
    canonical: "/privacy",
    title: "Privacy Policy | PDF Chef",
    description: "Read the PDF Chef privacy policy.",
  },
  // Renders the very same PrivacyPolicy component, so it is a duplicate rather
  // than an Android-specific document, and its title said otherwise.
  "/pdf-chef-privacy": {
    canonical: "/privacy",
    title: "Privacy Policy | PDF Chef",
    description: "Read the PDF Chef privacy policy covering the web app, Android app and iOS app.",
  },
  "/terms": {
    title: "Terms and Conditions | PDF Chef",
    description: "Read the PDF Chef terms and conditions.",
  },
  "/terms-and-conditions": {
    canonical: "/terms",
    title: "Terms and Conditions | PDF Chef",
    description: "Read the PDF Chef terms and conditions.",
  },
  // Reached from Settings. A list of dependencies is nothing for a searcher.
  "/licenses": {
    noindex: true,
    title: "Open-source licenses",
    description: "Open-source licenses",
  },
};

const escapeAttribute = (value) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const escapeText = (value) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const replaceTag = (html, pattern, replacement) => html.replace(pattern, replacement);

const appendCspSource = (policy, directiveName, source) => {
  const directives = policy.split(";").map((directive) => directive.trim());
  const index = directives.findIndex((directive) => directive === directiveName || directive.startsWith(`${directiveName} `));
  if (index < 0) return policy;

  const sources = directives[index].split(/\s+/);
  if (!sources.includes(source)) sources.push(source);
  directives[index] = sources.join(" ");
  return directives.filter(Boolean).join("; ");
};

const allowCloudflareWebAnalytics = (html) => html.replace(
  /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")([^"]*)("\s*\/?>)/i,
  (_match, prefix, policy, suffix) => {
    const withScript = appendCspSource(policy, "script-src", WEB_ANALYTICS_SCRIPT_ORIGIN);
    const withConnection = appendCspSource(withScript, "connect-src", WEB_ANALYTICS_CONNECT_ORIGIN);
    return `${prefix}${withConnection}${suffix}`;
  },
);

/** Every path the app actually renders something for; see routeMeta above. */
const isKnownRoute = (pathname) => {
  const normalizedPath = pathname === "/" ? "/" : pathname.replace(/\/+$/, "");
  return Object.prototype.hasOwnProperty.call(routeMeta, normalizedPath);
};

const applyRouteMeta = (html, pathname) => {
  const normalizedPath = pathname === "/" ? "/" : pathname.replace(/\/+$/, "");
  const meta = routeMeta[normalizedPath];
  if (!meta) return html;

  // A duplicate route points at the URL that should rank; everything else points
  // at itself. Without this, /privacy, /privacy-policy and /pdf-chef-privacy all
  // claimed to be the original of the same document.
  const canonicalPath = meta.canonical || normalizedPath;
  const canonicalUrl = `${ORIGIN}${canonicalPath === "/" ? "/" : canonicalPath}`;
  const title = escapeText(meta.title);
  const titleAttr = escapeAttribute(meta.title);
  const descriptionAttr = escapeAttribute(meta.description);
  const canonicalAttr = escapeAttribute(canonicalUrl);

  let nextHtml = html;
  nextHtml = replaceTag(nextHtml, /<title>[\s\S]*?<\/title>/i, `<title>${title}</title>`);
  nextHtml = replaceTag(nextHtml, /<meta\s+name="title"\s+content="[^"]*"\s*\/?>/i, `<meta name="title" content="${titleAttr}" />`);
  nextHtml = replaceTag(nextHtml, /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i, `<meta name="description" content="${descriptionAttr}" />`);
  nextHtml = replaceTag(nextHtml, /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i, `<meta property="og:url" content="${canonicalAttr}" />`);
  nextHtml = replaceTag(nextHtml, /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i, `<meta property="og:title" content="${titleAttr}" />`);
  nextHtml = replaceTag(nextHtml, /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i, `<meta property="og:description" content="${descriptionAttr}" />`);
  nextHtml = replaceTag(nextHtml, /<meta\s+property="twitter:url"\s+content="[^"]*"\s*\/?>/i, `<meta property="twitter:url" content="${canonicalAttr}" />`);
  nextHtml = replaceTag(nextHtml, /<meta\s+property="twitter:title"\s+content="[^"]*"\s*\/?>/i, `<meta property="twitter:title" content="${titleAttr}" />`);
  nextHtml = replaceTag(nextHtml, /<meta\s+property="twitter:description"\s+content="[^"]*"\s*\/?>/i, `<meta property="twitter:description" content="${descriptionAttr}" />`);
  for (const [property, value] of [
    ["og:image", SHARE_IMAGE.url], ["og:image:width", SHARE_IMAGE.width], ["og:image:height", SHARE_IMAGE.height],
    ["og:image:alt", SHARE_IMAGE.alt], ["twitter:image", SHARE_IMAGE.url], ["twitter:image:alt", SHARE_IMAGE.alt],
  ]) {
    nextHtml = replaceTag(nextHtml, new RegExp(`<meta\\s+property="${property}"\\s+content="[^"]*"\\s*/?>`, "i"), `<meta property="${property}" content="${escapeAttribute(value)}" />`);
  }
  nextHtml = replaceTag(nextHtml, /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i, `<link rel="canonical" href="${canonicalAttr}" />`);
  // `follow` rather than `none`: these pages still link onward to the tools.
  if (meta.noindex) {
    nextHtml = replaceTag(nextHtml, /<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/i, `<meta name="robots" content="noindex, follow" />`);
  }

  return nextHtml;
};

/*
 * Old and new version side by side (owner, 25 Nov 2026). The deployment holds the new build at the
 * root and the old build's page and service worker in /__old/ (their hashed /assets/ files sit
 * together in /assets/). A cookie picks the version; without it a visitor gets the new one
 * (owner, 2 Dec 2026: the new version is the default, and the old one is chosen only in Settings).
 * /__version/old and /__version/new set the cookie and go back to the page (`to`). The new
 * build is marked with a meta tag, so its Settings shows the switch; the old build, which cannot be
 * changed, gets a small switch back to the new one on Home from /__version/switch.js. A deployment
 * without /__old/ (a local preview, a plain deploy) serves the root build to everyone.
 */
const VERSION_COOKIE = "pdfchef_version";
const OLD_SHELL = "/__old/";

const readVersion = (request) =>
  /(?:^|;\s*)pdfchef_version=old(?:;|$)/.test(request.headers.get("cookie") || "") ? "old" : "new";

// Only a path on this site: no "//" or "/\\" (browsers read a backslash as a slash), no tab, newline
// or other control character (stripped before parsing), and nothing that resolves to another host
// (review C-4).
const safeReturnPath = (value) => {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("/__")) return "/";
  if (/[\\\u0000-\u001f\u007f]/.test(value) || value.startsWith("//")) return "/";
  try {
    const target = new URL(value, ORIGIN);
    // Check the resolved path again: "/.//evil.example" resolves to "//evil.example".
    const path = `${target.pathname}${target.search}${target.hash}`;
    return target.origin === ORIGIN && !path.startsWith("//") && !path.startsWith("/__") ? path : "/";
  } catch {
    return "/";
  }
};

const SWITCH_WORDS = {
  ar: ["الإصدار القديم", "الإصدار الجديد", "إصدار الموقع"], da: ["Gammel version", "Ny version", "Webstedsversion"],
  de: ["Alte Version", "Neue Version", "Website-Version"], en: ["Old version", "New version", "Website version"],
  es: ["Versión anterior", "Versión nueva", "Versión del sitio web"], fr: ["Ancienne version", "Nouvelle version", "Version du site"],
  hi: ["पुराना संस्करण", "नया संस्करण", "वेबसाइट संस्करण"], id: ["Versi lama", "Versi baru", "Versi situs web"],
  it: ["Versione precedente", "Nuova versione", "Versione del sito"], ja: ["旧バージョン", "新バージョン", "ウェブサイトのバージョン"],
  ko: ["이전 버전", "새 버전", "웹사이트 버전"], nl: ["Oude versie", "Nieuwe versie", "Websiteversie"],
  pl: ["Stara wersja", "Nowa wersja", "Wersja strony"], pt: ["Versão antiga", "Versão nova", "Versão do site"],
  ru: ["Старая версия", "Новая версия", "Версия сайта"], sv: ["Gammal version", "Ny version", "Webbplatsversion"],
  tr: ["Eski sürüm", "Yeni sürüm", "Web sitesi sürümü"], "zh-hans": ["旧版", "新版", "网站版本"], "zh-hant": ["舊版", "新版", "網站版本"],
};

// The old build's switch: a slim bar above the app on Home only, outside React's root.
const SWITCH_SCRIPT = `(() => {
  const words = ${JSON.stringify(SWITCH_WORDS)};
  const pick = () => {
    const lang = (document.documentElement.lang || "en").toLowerCase();
    if (lang.startsWith("zh")) return words[/hant|tw|hk|mo/.test(lang) ? "zh-hant" : "zh-hans"];
    return words[lang.split("-")[0]] || words.en;
  };
  const bar = document.createElement("nav");
  bar.style.cssText = "justify-content:center;padding:calc(env(safe-area-inset-top,0px) + 10px) 16px 2px;background:var(--surface-canvas,transparent)";
  const group = document.createElement("div");
  group.style.cssText = "display:inline-flex;gap:2px;padding:2px;border:1px solid var(--border-strong,#d9c9c0);border-radius:999px;background:var(--surface-raised,#fff);font:600 13px/1.2 system-ui,sans-serif";
  const segment = (selected) => {
    const element = document.createElement(selected ? "span" : "a");
    element.style.cssText = "display:inline-flex;align-items:center;min-height:36px;padding:0 14px;border-radius:999px;text-decoration:none;"
      + (selected ? "background:var(--accent-rest,#b3261e);color:var(--text-on-accent,#fff)" : "color:var(--text-primary,#241a17)");
    return element;
  };
  const oldPart = segment(true);
  oldPart.setAttribute("aria-current", "true");
  const newPart = segment(false);
  newPart.href = "/__version/new?to=/";
  group.append(oldPart, newPart);
  bar.append(group);
  const render = () => {
    const [oldWord, newWord, label] = pick();
    oldPart.textContent = oldWord;
    newPart.textContent = newWord;
    bar.setAttribute("aria-label", label);
    bar.style.display = location.pathname === "/" ? "flex" : "none";
  };
  for (const name of ["pushState", "replaceState"]) {
    const original = history[name];
    history[name] = function (...args) { const result = original.apply(this, args); render(); return result; };
  }
  addEventListener("popstate", render);
  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  render();
  document.body.prepend(bar);
})();`;

const fetchOldBuild = async (context, url, path) => {
  if (!context.env || !context.env.ASSETS) return null;
  const response = await context.env.ASSETS.fetch(new Request(new URL(path, url)));
  if (response.ok) return response;
  await response.body?.cancel();
  return null;
};

/** Whether this deployment holds the old build. Only the status is needed, so the body is let go (review F-24). */
const hasOldBuild = async (context, url) => {
  const response = await fetchOldBuild(context, url, OLD_SHELL);
  if (!response) return false;
  await response.body?.cancel();
  return true;
};

export async function onRequest(context) {
  const url = new URL(context.request.url);

  if (url.hostname === "pdftools.dhananjaytech.app") {
    url.hostname = "pdfchef.dhananjaytech.app";
    return Response.redirect(url.toString(), 308);
  }

  if (url.pathname === "/__version/old" || url.pathname === "/__version/new") {
    const version = url.pathname.endsWith("/new") ? "new" : "old";
    return new Response(null, {
      status: 303,
      headers: {
        Location: safeReturnPath(url.searchParams.get("to")),
        "Set-Cookie": `${VERSION_COOKIE}=${version}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`,
        "Cache-Control": "no-store",
      },
    });
  }
  if (url.pathname === "/__version/switch.js") {
    return new Response(SWITCH_SCRIPT, { headers: { "content-type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" } });
  }

  const version = readVersion(context.request);
  // Two builds answer one URL, so a cached copy's validator says nothing about the other build.
  const request = new Request(context.request);
  request.headers.delete("if-none-match");
  request.headers.delete("if-modified-since");
  let response = await context.next(request);
  // The old build's own service worker, so an old page and its files stay one version.
  if (version === "old" && url.pathname === "/sw.js" && context.request.method === "GET") {
    const oldWorker = await fetchOldBuild(context, url, `${OLD_SHELL}sw.js`);
    if (oldWorker) {
      await response.body?.cancel();
      response = oldWorker;
    }
  }
  const contentType = response.headers.get("content-type") || "";
  if (context.request.method !== "GET") {
    return response;
  }

  if (!contentType.includes("text/html")) {
    const isHashedAsset = url.pathname.startsWith("/assets/");
    const isStableShellFile = url.pathname === "/sw.js" || url.pathname === "/site.webmanifest";
    if (!isHashedAsset && !isStableShellFile) return response;

    const headers = new Headers(response.headers);
    if (url.pathname === "/sw.js") headers.append("Vary", "Cookie");
    headers.set(
      "Cache-Control",
      isHashedAsset
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    );
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  const oldShell = version === "old" && !url.pathname.startsWith("/__old/")
    ? await fetchOldBuild(context, url, OLD_SHELL)
    : null;
  if (oldShell) await response.body?.cancel();
  const page = oldShell ? await oldShell.text() : await response.text();
  // Only a deployment that holds both builds offers the switch.
  const switchable = version === "old" ? oldShell !== null : await hasOldBuild(context, url);
  const html = !switchable ? page
    : oldShell ? page.replace(/<\/head>/i, '<script src="/__version/switch.js" defer></script></head>')
      : page.replace(/<\/head>/i, '<meta name="pdfchef-version-switch" content="new" /></head>');
  const analyticsReadyHtml = url.origin === ORIGIN ? allowCloudflareWebAnalytics(html) : html;
  const rewrittenHtml = applyRouteMeta(analyticsReadyHtml, url.pathname);
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.set("Cache-Control", "no-cache");
  headers.append("Vary", "Cookie");
  headers.delete("etag");
  // Other sites may not frame the app (review F-2). index.html's meta policy cannot say this: a
  // meta-delivered frame-ancestors is ignored, so it is sent as a header.
  headers.set("X-Frame-Options", "DENY");
  headers.set("Content-Security-Policy", "frame-ancestors 'none'");
  // `/*  /index.html  200` in public/_redirects means a typo, a stale backlink or
  // a scraped junk URL is served the shell with a 200 and the default metadata:
  // a soft 404, which Search Console flags and which lets any URL variant
  // accumulate signals. The body still loads the app, so the client-side
  // redirect to Home is unchanged; only the status a crawler reads differs.
  const status = isKnownRoute(url.pathname) ? response.status : 404;
  return new Response(rewrittenHtml, {
    status,
    statusText: response.statusText,
    headers,
  });
}
