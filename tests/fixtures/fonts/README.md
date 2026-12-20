# Font regression fixtures

`NotoSansHebrew.ttf` is the unmodified Google Fonts variable TrueType font, used only to check that ordinary PDF redraw refuses right-to-left mixed-script text even when the original embedded font covers it. It is not bundled with the application.

Source: https://github.com/google/fonts/tree/main/ofl/notosanshebrew
Download: https://raw.githubusercontent.com/google/fonts/main/ofl/notosanshebrew/NotoSansHebrew%5Bwdth,wght%5D.ttf
License: SIL Open Font License, in `NotoSansHebrew-OFL.txt`.

`HoleySans-Regular.ttf` is Liberation Sans 2.1.5 subset to "AVtexandmorzbZx H" with the outlines of "z" and "b" removed while they stay in the character map, which is how design tools subset fonts into PDFs. Renamed because "Liberation" is a Reserved Font Name. Used to check that Edit PDF treats such letters as missing and fills them. License: SIL Open Font License, in `HoleySans-OFL.txt`.
