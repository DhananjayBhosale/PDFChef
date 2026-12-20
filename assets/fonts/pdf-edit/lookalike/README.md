# Edit PDF lookalike fonts

Edit PDF redraws a paragraph with the PDF's own font. When that font is a subset that lacks a
letter the reader typed, the letter is filled from the closest font here, scaled to the PDF font's
x-height (`services/pdfLookalikeFonts.ts`). The weight is chosen by measuring the PDF font's stem
thickness, so Inter, Montserrat, Roboto, Noto Sans and Open Sans come in several weights (Thin to Bold).

All files are under the SIL Open Font License 1.1 (license files beside them). Each is a static
instance, subset to Latin, with hinting and layout tables removed. The subset range is:

- U+0020–007E, U+00A0–017F and common punctuation, currency and arrows (the first range, Dec 2026);
- U+0180–024F (Latin Extended-B) and U+1E00–1EFF (Latin Extended Additional), which hold the
  Vietnamese letters (U+01A0–01B0, U+1EA0–1EF9);
- U+0300–036F (combining marks);
- U+20A0–20C0 (currency, with ₹ U+20B9) and U+2116 (№).

A file has only the letters its source has:

| Letter | Files without it |
|---|---|
| Vietnamese (ơ ư ạ ả ầ ễ …) | Poppins |

Liberation 2.1.5 and Open Sans have no ₹. It was added afterwards (19 Dec 2026, fontTools; the
originals are in output/web/overnight-2026-12-18/lookalike-before-rupee/): ChefFillSans from Arimo
1.341 and ChefFillSerif from Tinos 1.340 at the same weight and slant (Liberation is drawn from
Arimo and Tinos, so it is the same design); ChefFillMono from Arimo, centred in the 1229-unit cell
(Cousine has no ₹); OpenSans from Noto Sans at the same weight and slant (Noto Sans grew out of Open
Sans), scaled from 1000 to 2048 units. In each, ₹ is as wide as a figure.

Combining marks are glyphs only: the mark positioning table (GPOS) is removed, so a stacked mark is
not placed over its letter. Vietnamese is drawn from the precomposed letters.

```
fonttools varLib.instancer <variable>.ttf wght=<w> [wdth=100|opsz=14] --static -o tmp.ttf
fonttools subset tmp.ttf --unicodes=<ranges above> --no-hinting --layout-features='' \
  --drop-tables+=GSUB,GPOS,GDEF,kern,DSIG,STAT,fvar,gvar,avar,HVAR,MVAR,cvar --notdef-outline
```

| Files | Source |
|---|---|
| Inter, Roboto, OpenSans, Montserrat, NotoSans, NotoSerif | Google Fonts variable fonts (github.com/google/fonts, Dec 2026) |
| Poppins | Google Fonts static fonts |
| ChefFillHumanist | Lato 2 (Google Fonts), renamed: "Lato" is a Reserved Font Name |
| ChefFillOffice | Carlito (metric-compatible with Calibri), renamed: "Carlito" is a Reserved Font Name |
| ChefFillSans, ChefFillSerif, ChefFillMono | Liberation 2.1.5 (metric-compatible with Arial, Times New Roman, Courier New), renamed: "Liberation" is a Reserved Font Name |
