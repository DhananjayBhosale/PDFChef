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
| `locked-bad-xref.pdf` | `locked-user-aes256.pdf` (password `corpus-open`) with every xref offset wrong | Right password: "could not be read". Wrong password: "Check password" |
| `owner-only-bad-xref.pdf` | `locked-owner-only.pdf` with every xref offset wrong | Unlock and Protect: "could not be read" |

The encrypted two change bytes when the corpus is rebuilt (qpdf picks a new salt).
