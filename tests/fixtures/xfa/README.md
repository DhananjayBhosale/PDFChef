# Real XFA forms

| File | What | Source and licence |
|---|---|---|
| `irs-fw9-static.pdf` | IRS Form W-9 (Rev. March 2024): 6 pages, 23 form fields, static XFA (no `/NeedsRendering`) | https://www.irs.gov/pub/irs-pdf/fw9.pdf, downloaded 10 Dec 2026. A work of the US government, in the public domain |

Used by `tests/services/pdfPageCopy.test.ts`. No dynamic XFA form with a clear licence was found for this folder:
the pdf.js test forms have no stated licence, and Canada's IMM forms are under Crown copyright. The generated
`tests/fixtures/pdf-corpus/form-xfa-dynamic.pdf` stands in for one.
