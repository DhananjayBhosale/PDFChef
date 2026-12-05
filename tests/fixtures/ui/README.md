# UI fixtures

Made by `scripts/lib/tool-ui.mjs` (`ensureFixtures`). Delete a file to have it rebuilt, except `controls-baseline.json`.

- `sample.docx`: one page, two paragraphs.
- `sample.pptx`: one blank-layout slide.
- `fillable.pdf`: a text field and a checkbox.
- `locked.pdf`: `qa-sample.pdf` encrypted with AES-128, password `pdfchef-qa`.
- `controls-baseline.json`: every control of the old UI (12 Nov 2026), the record `scripts/verify-ui-controls.mjs` checks that no control was removed. Never re-record it.
