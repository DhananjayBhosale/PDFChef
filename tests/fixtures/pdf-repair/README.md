# Repair fixtures

Damaged PDFs for the Protect and Unlock repair path (`runQpdfOnReadableCopy` in `services/pdfDocument.ts`),
checked by `qpdf-repair-guard` and `qpdf-damaged-locked-messages` in `scripts/verify-corpus-regressions.mjs`.
All are made by `node scripts/pdf-corpus/make-repair-fixtures.mjs`. The generated ones are under the repository's MIT licence.
`source/irs-i1040gi-p79.pdf` is page 79 of the IRS's Form 1040 instructions (https://www.irs.gov/pub/irs-pdf/i1040gi.pdf,
downloaded 10 Dec 2026), copied alone with pdf-lib; it is a work of the US government, in the public domain.

qpdf stops on every file. pdf.js reads each one as a reader shows it.

| File | Damage | Expected |
|---|---|---|
| `honest-plain.pdf` | One stream `/Length` 5 bytes too long | Protect and Unlock save it |
| `honest-form.pdf` | The same, on a form with a filled text field | Protect and Unlock save it, with the value |
| `honest-varying.pdf` | `source/irs-i1040gi-p79.pdf` with `startxref` 11 bytes too far. pdf.js draws this page a few pixels differently from one drawing to the next | Protect and Unlock save it every time (run 4 times each) |
| `stale-words.pdf` | As `honest-plain`, plus an old copy of page 1's content with other words after the live one | Refused: "could not be read" |
| `stale-drawing.pdf` | As above, the old copy has the same words and a black box | Refused |
| `stale-field.pdf` | As `honest-form`, plus an old copy of the field holding "Stale Value" | Refused |
| `stale-faint-box.pdf` | `pdf-corpus/plain-6p.pdf` with a wrong `/Length` on a stream other than page 1's content, plus an old copy of page 1's content with the same words and a 300 × 200 pt box in 6% grey | Refused |
| `stale-scan-comma-dot.pdf` | A scanned page (one JPEG, no words) with a wrong `/Length` on a stream other than the image, plus an old copy of the image where the 11 pt "1,350.00" reads "1.350,00" | Refused |
| `stale-scan-digit-10pt.pdf` | As above, 10 pt: "1,360.00" reads "1,380.00" | Refused |
| `stale-scan-digit-9pt.pdf` | As above, 9 pt and 3 px further right: "1,360.00" reads "1,380.00" | Refused |
| `locked-bad-xref.pdf` | `locked-user-aes256.pdf` (password `corpus-open`) with every xref offset wrong | Right password: "could not be read". Wrong password: "Check password" |
| `owner-only-bad-xref.pdf` | `locked-owner-only.pdf` with every xref offset wrong | Unlock and Protect: "could not be read" |

The encrypted two change bytes when the corpus is rebuilt (qpdf picks a new salt).

The `stale-faint-box` and `stale-scan-*` files are not made by `make-repair-fixtures.mjs`. They come as they are from
review pdfchef-followups-3 (its `make-probes.mjs` and `make-probes2.mjs`; the scans are Chromium screenshots of an
invoice, so a rebuild on another machine draws other pixels). The reviewer gave them for use here. Each differs from the
live page by a few pixels a few levels apart at the guard's 256 px, which a 16-level drawing tolerance saved.

No fixture covers pdf.js noise that lasts for a whole load of a file (the guard's fresh loads,
`SHOWN_DOCUMENT_LOADS` in `services/pageDrawingMatch.ts`). The one file seen doing it, pdf.js's
`test/pdfs/issue12337.pdf` (page 7), states no licence, so it is not committed. The unit tests in
`tests/services/pageDrawingMatch.test.ts` cover the rule.
