<p align="center">
  <img src="assets/brand/pdf-chef-logo-exact.png" alt="PDF Chef logo" width="120" height="120">
</p>

<h1 align="center">PDF Chef</h1>

<p align="center">
  <strong>Open-source PDF tools for private documents.</strong>
  <br>
  Merge, split, convert, sign, clean, OCR, compare, and secure PDFs in your browser with no server upload for PDF processing.
</p>

<p align="center">
  <a href="https://pdfchef.dhananjaytech.app/"><strong>Use the app</strong></a>
  ·
  <a href="https://play.google.com/store/apps/details?id=com.dhananjaytech.pdfchef">Android app</a>
  ·
  <a href="https://apps.apple.com/app/pdf-chef/id6811619417">iPhone app</a>
  ·
  <a href="#privacy-first-by-design">Privacy model</a>
  ·
  <a href="#toolkit">Toolkit</a>
  ·
  <a href="#run-locally">Run locally</a>
  ·
  <a href="#download-a-release">Download</a>
  ·
  <a href="#contributing">Contribute</a>
</p>

<p align="center">
  <a href="https://pdfchef.dhananjaytech.app/">
    <img alt="Live app" src="https://img.shields.io/badge/live-pdfchef.dhananjaytech.app-f97316?style=flat-square&logo=cloudflarepages&logoColor=white">
  </a>
  <a href="./LICENSE">
    <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-111827?style=flat-square">
  </a>
  <img alt="Open source" src="https://img.shields.io/badge/open%20source-yes-059669?style=flat-square">
  <img alt="No server uploads" src="https://img.shields.io/badge/PDF%20uploads-none-10b981?style=flat-square">
  <img alt="Browser processing" src="https://img.shields.io/badge/processing-browser%20local-2563eb?style=flat-square">
  <img alt="Tools" src="https://img.shields.io/badge/tools-38-7c3aed?style=flat-square">
  <img alt="React" src="https://img.shields.io/badge/React-18-149eca?style=flat-square&logo=react&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5-3178c6?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Vite" src="https://img.shields.io/badge/Vite-8-646cff?style=flat-square&logo=vite&logoColor=white">
</p>

<p align="center">
  <a href="https://pdfchef.dhananjaytech.app/">
    <img src="public/og-image.png" alt="PDF Chef: private PDF tools for web, Android and iPhone. Files stay on your device." width="100%">
  </a>
</p>

---

## Why PDF Chef

Online PDF tools often ask users to upload sensitive documents before doing anything useful. PDF Chef is built around the opposite promise: serve the app, then process the document locally in the browser.

That matters for contracts, invoices, tax forms, school records, IDs, resumes, internal reports, legal drafts, and every other file users should not casually upload to a random conversion server.

<table>
  <tr>
    <td><strong>Private by default</strong><br>No PDF file upload for normal tool workflows.</td>
    <td><strong>Open source</strong><br>MIT licensed and inspectable on GitHub.</td>
    <td><strong>Browser local</strong><br>PDF.js, pdf-lib, jsPDF, JSZip, and Tesseract.js run client-side.</td>
  </tr>
  <tr>
    <td><strong>No account wall</strong><br>Use the public app without signing in.</td>
    <td><strong>Practical toolkit</strong><br>38 tools, and the same app on Android and iPhone.</td>
    <td><strong>Static deploy</strong><br>Hosted on Cloudflare Pages, portable to static hosts.</td>
  </tr>
</table>

## Privacy-first by design

PDF Chef is not a cloud conversion pipeline. It is a static web app with client-side PDF operations.

| User concern | PDF Chef answer |
| --- | --- |
| Will my PDF be uploaded? | No PDF file is uploaded to a PDF Chef server for the core tools. |
| Where does processing happen? | In the browser on the user's device. |
| Do I need an account? | No account is required. |
| Can I inspect the code? | Yes. The project is open source under MIT. |
| What network requests exist? | The browser downloads app assets, scripts, styles, and workers from the deployed site. User PDFs are handled locally by the app. |
| Can this be self-hosted? | Yes. Build the Vite app and serve the static output. |

### Privacy guarantees

- User-selected PDFs stay on the device during normal PDF tool workflows.
- PDF operations are implemented with browser-side libraries instead of a document-processing backend.
- No required login, workspace, or cloud storage account.
- No third-party document conversion API.
- Security-sensitive reports are handled privately through [SECURITY.md](./SECURITY.md).
- New contributions are expected to preserve the no-upload model.

## Toolkit

PDF Chef has 38 tools. Thirty-seven run in the browser; **Verify PDF signatures** runs only in
the Android and iPhone apps, and its web page says so. Twenty-six tools map to the Android
app's own tool list (including the reader). The catalog verifier keeps names, routes, and
Android mappings aligned. Each icon opens the tool in the live app.

### Edit

<table>
  <tr>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/view"><img src="public/tool-icons/tool_icon_read_pdf.svg" width="48" height="48" alt=""><br><sub><b>View PDF</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/merge"><img src="public/tool-icons/tool_icon_merge_pdf.png" width="48" height="48" alt=""><br><sub><b>Merge PDF</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/split"><img src="public/tool-icons/tool_icon_split_pdf.png" width="48" height="48" alt=""><br><sub><b>Split PDF</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/edit"><img src="public/tool-icons/tool_icon_edit_pdf.png" width="48" height="48" alt=""><br><sub><b>Edit PDF</b> (beta)</sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/make-fillable"><img src="public/tool-icons/tool_icon_make_fillable.svg" width="48" height="48" alt=""><br><sub><b>Make Fillable</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/sign"><img src="public/tool-icons/tool_icon_sign_pdf.png" width="48" height="48" alt=""><br><sub><b>Sign PDF</b></sub></a></td>
  </tr>
  <tr>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/watermark"><img src="public/tool-icons/tool_icon_watermark_pdf.png" width="48" height="48" alt=""><br><sub><b>Watermark PDF</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/delete-pages"><img src="public/tool-icons/tool_icon_delete_pages.png" width="48" height="48" alt=""><br><sub><b>Delete Pages</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/page-numbers"><img src="public/tool-icons/tool_icon_page_numbers.png" width="48" height="48" alt=""><br><sub><b>Page Numbers</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/reorder"><img src="public/tool-icons/tool_icon_reorder_pages.png" width="48" height="48" alt=""><br><sub><b>Reorder Pages</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/rotate"><img src="public/tool-icons/tool_icon_rotate_pages.png" width="48" height="48" alt=""><br><sub><b>Rotate Pages</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/extract"><img src="public/tool-icons/tool_icon_extract_pages.png" width="48" height="48" alt=""><br><sub><b>Extract Pages</b></sub></a></td>
  </tr>
  <tr>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/crop"><img src="public/tool-icons/tool_icon_crop.svg" width="48" height="48" alt=""><br><sub><b>Crop</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/header-footer"><img src="public/tool-icons/tool_icon_header_footer.svg" width="48" height="48" alt=""><br><sub><b>Header &amp; Footer</b></sub></a></td>
  </tr>
</table>

### Convert

<table>
  <tr>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/make-pdf"><img src="public/tool-icons/tool_icon_create_pdf.png" width="48" height="48" alt=""><br><sub><b>Create PDF</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/image-to-pdf"><img src="public/tool-icons/tool_icon_image_to_pdf.png" width="48" height="48" alt=""><br><sub><b>Image to PDF</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/pdf-to-jpg"><img src="public/tool-icons/tool_icon_pdf_to_image.png" width="48" height="48" alt=""><br><sub><b>PDF to Image</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/pdf-to-word"><img src="public/tool-icons/tool_icon_pdf_to_word.png" width="48" height="48" alt=""><br><sub><b>PDF to Word</b> (beta)</sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/word-to-pdf"><img src="public/tool-icons/tool_icon_word_to_pdf.png" width="48" height="48" alt=""><br><sub><b>Word to PDF</b> (beta)</sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/powerpoint-to-pdf"><img src="public/tool-icons/tool_icon_powerpoint_to_pdf.png" width="48" height="48" alt=""><br><sub><b>PowerPoint to PDF</b> (beta)</sub></a></td>
  </tr>
  <tr>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/ocr"><img src="public/tool-icons/tool_icon_extract_text.png" width="48" height="48" alt=""><br><sub><b>Extract Text</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/extract-images"><img src="public/tool-icons/tool_icon_extract_images.svg" width="48" height="48" alt=""><br><sub><b>Extract images</b></sub></a></td>
  </tr>
</table>

### Optimize

<table>
  <tr>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/compress"><img src="public/tool-icons/tool_icon_compress_pdf.png" width="48" height="48" alt=""><br><sub><b>Compress PDF</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/flatten"><img src="public/tool-icons/tool_icon_flatten_pdf.png" width="48" height="48" alt=""><br><sub><b>Flatten PDF</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/repair"><img src="public/tool-icons/tool_icon_repair_pdf.png" width="48" height="48" alt=""><br><sub><b>Repair PDF</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/compare"><img src="public/tool-icons/tool_icon_compare_summary.png" width="48" height="48" alt=""><br><sub><b>Compare Summary</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/remove-blank-pages"><img src="public/tool-icons/tool_icon_remove_blank_pages.svg" width="48" height="48" alt=""><br><sub><b>Remove blank pages</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/batch"><img src="public/tool-icons/tool_icon_batch.svg" width="48" height="48" alt=""><br><sub><b>Batch Processing</b></sub></a></td>
  </tr>
</table>

### Secure

<table>
  <tr>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/verify-signatures"><img src="public/tool-icons/tool_icon_verify_signatures.svg" width="48" height="48" alt=""><br><sub><b>Verify PDF signatures</b> (apps only)</sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/protect"><img src="public/tool-icons/tool_icon_protect_pdf.png" width="48" height="48" alt=""><br><sub><b>Protect PDF</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/unlock"><img src="public/tool-icons/tool_icon_unlock_pdf.png" width="48" height="48" alt=""><br><sub><b>Unlock PDF</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/metadata"><img src="public/tool-icons/tool_icon_metadata.png" width="48" height="48" alt=""><br><sub><b>Document Info</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/remove-metadata"><img src="public/tool-icons/tool_icon_remove_metadata.svg" width="48" height="48" alt=""><br><sub><b>Remove hidden info</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/remove-annotations"><img src="public/tool-icons/tool_icon_remove_annotations.svg" width="48" height="48" alt=""><br><sub><b>Remove comments</b></sub></a></td>
  </tr>
  <tr>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/sanitize"><img src="public/tool-icons/tool_icon_sanitize.svg" width="48" height="48" alt=""><br><sub><b>Clean Up</b></sub></a></td>
  </tr>
</table>

### Create

<table>
  <tr>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/invoice"><img src="public/tool-icons/tool_icon_invoice.svg" width="48" height="48" alt=""><br><sub><b>Invoice</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/receipt"><img src="public/tool-icons/tool_icon_receipt.svg" width="48" height="48" alt=""><br><sub><b>Receipt</b></sub></a></td>
    <td align="center" width="130"><a href="https://pdfchef.dhananjaytech.app/quote"><img src="public/tool-icons/tool_icon_quote.svg" width="48" height="48" alt=""><br><sub><b>Quote</b></sub></a></td>
  </tr>
</table>

**Make Fillable** suggests fields from selectable text
labels and visible form geometry, and also lets you draw text, multiline, checkbox, radio,
and dropdown fields manually. Export creates real AcroForm fields rather than a screenshot
or flattened overlay. The expanded **Edit PDF** workspace can fill detected form fields and
add, move, resize, and delete text, images, rectangles, ellipses, lines, and arrows, with
undo/redo before export.

**Word to PDF** accepts `.docx` files and preserves text, line breaks, tabs, table-cell text,
and explicit page breaks; it does not reproduce Word styling, images, or table grids.
**PowerPoint to PDF** renders `.pptx` slides locally at their native aspect ratio; fonts may
be substituted, and speaker notes, animations, video, and audio are not exported.
**Batch Processing** applies one of 13 operations (compress, split, PDF to image, PDF to
Word, rotate, protect, unlock, clear metadata, flatten, extract text, watermark, page
numbers, or repair) to multiple PDFs and downloads one ZIP.

## Product quality

- **Preview-first workflows**: compression, signing, watermarking, page numbers, OCR, compare, and conversion flows show visual feedback before export.
- **Cleanup tools**: remove metadata, annotations, blank pages, and hidden document data.
- **Mobile-aware UI**: touch-friendly page operations and responsive layouts.
- **Local workspace**: output history is stored in browser IndexedDB (up to 50 outputs), while
  settings, recent tools, and onboarding state are kept locally in this browser.
- **Offline workspace**: after one successful online load, the versioned service worker cache
  includes every routed tool, local font, PDF/QPDF worker, and the English OCR runtime/model.
- **SEO coverage**: each public tool has route-level metadata and sitemap coverage.
- **Catalog verification**: `npm run test:catalog` prevents catalog, route, SEO, sitemap, and Android-parity drift.

## Architecture

```text
Browser
  -> React + TypeScript UI
  -> PDF.js for parsing and rendering
  -> pdf-lib and jsPDF for document edits and exports
  -> Tesseract.js for OCR
  -> JSZip for packaged downloads
  -> Local download back to the user

Cloudflare Pages
  -> Serves static HTML, CSS, JS, images, and workers
  -> Does not receive user PDFs for core processing

Browser workspace
  -> IndexedDB stores optional local output history (up to 50 files)
  -> localStorage stores settings, recent tools, savings, and onboarding state
  -> Service worker precaches the complete production artifact for offline startup and tools
```

## Tech stack

| Layer | Tools |
| --- | --- |
| App | React 18, TypeScript, Vite |
| Styling | Tailwind CSS, lucide-react |
| PDF runtime | PDF.js, pdf-lib, jsPDF |
| OCR and assets | Tesseract.js, JSZip, browser-side DOCX/PPTX renderers |
| Hosting | Cloudflare Pages |
| Mobile apps | Capacitor 8 wraps the same web build for Android and iOS |
| Verification | TypeScript, unit tests, catalog verifier, Playwright browser checks |

## Run locally

Prerequisite: Node.js 20.19 or newer (Vite 8 needs it).

```bash
npm install
npm run dev
```

Open the local URL printed by Vite.

## Quality checks

```bash
npm run lint
npm run test:catalog
npm run build
# With a production preview already running:
PDF_CHEF_URL=http://127.0.0.1:4173 npm run test:browser:parity
```

`test:catalog` verifies that catalog tools (`components/Tools/toolCatalog.ts`) have matching
app routes, SEO metadata, and sitemap entries, that every tool declares whether it runs in
the browser, and that every Android tool listed in `ANDROID_TOOLS` maps to exactly one
catalog entry, in the app's own order.

## Privacy limitations

“Local processing” means the document bytes are processed by this browser and are not sent to
a PDF Chef document-processing backend. It does not make the browser or device an isolated
environment: the deployed site still receives normal requests needed to deliver its assets,
and Cloudflare may process standard delivery and security metadata such as IP address, user
agent, and request URL. Browser extensions, compromised devices, shared-device users, browser
storage policies, and operating-system backups are outside PDF Chef's control.

The optional local history stores generated output blobs in IndexedDB until you delete them or
clear history; disable it for shared devices. Offline startup is limited to assets already
cached after a successful online load, and large files may still exceed available browser
memory. Review converted Word and PowerPoint output before sharing because those converters
intentionally support a defined subset of source formatting. OCR and other browser workers
also depend on the device's available CPU, memory, and browser capabilities.

## Deploy

The production app is deployed on Cloudflare Pages:

[https://pdfchef.dhananjaytech.app/](https://pdfchef.dhananjaytech.app/)

Build output lives in `dist`:

```bash
npm run build
```

## Download a release

PDF Chef releases include a ready-to-serve static ZIP. This is useful when you want to run the app locally or host it yourself without setting up the development toolchain.

1. Open the [latest release](https://github.com/DhananjayBhosale/PDFChef/releases/latest).
2. Download `pdfchef-<version>.zip`.
3. Extract the ZIP.
4. Serve the extracted folder with any static HTTP server.

Quick start:

```bash
# Using Python
cd pdfchef
python -m http.server 8080

# Or using Node.js
npx serve .
```

Then open [http://localhost:8080](http://localhost:8080).

Do not open `index.html` directly from the filesystem. Browser security rules can block module scripts and PDF workers when loaded from `file://`.

## Project structure

```text
components/      React UI, pages, tools, SEO helpers
services/        Browser-side PDF operations
hooks/           Shared React state and PDF handoff helpers
scripts/         Verification and benchmark utilities
public/          Static assets, robots.txt, sitemap.xml
design-system/   Durable product and UI decisions
```

## Roadmap

- More browser-safe PDF cleanup tools
- Stronger automated tests around PDF operations
- Better large-file performance and progress reporting
- Accessibility audits for every tool route
- Optional self-hosting guide

## Contributing

Contributions are welcome when they strengthen the local-first PDF model.

High-value areas:

- new tools that preserve the no-upload privacy model
- browser-side performance improvements for large PDFs
- accessibility fixes
- focused tests around PDF operations and route coverage
- documentation that makes privacy and local processing easier to verify

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening a pull request.

## Security

Please do not open public issues for security-sensitive reports. See [SECURITY.md](./SECURITY.md).

## License

PDF Chef is open source under the [MIT License](./LICENSE).
