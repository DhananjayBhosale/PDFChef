package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class PdfReaderSearchEngineTest {
    @Test public void decryptedSearchScratchNeverUsesDiskAndRemainsBounded() {
        var memory = PdfReaderSearchEngine.searchMemory();
        assertTrue(memory.useMainMemory());
        assertFalse(memory.useTempFile());
        assertTrue(memory.isMainMemoryRestricted());
        assertTrue(memory.getMaxMainMemoryBytes() > 0);
        assertTrue(memory.getMaxMainMemoryBytes() <= 96L * 1024 * 1024);
    }

    @Test public void keepsOnlyMatchingPagesAndIgnoresCase() {
        FakePages pages = new FakePages("Alpha alpha", "nothing", "ALPHA and more");
        PdfReaderSearchEngine.Result result = PdfReaderSearchEngine.search(pages, " alpha ");

        assertEquals(PdfReaderSearchEngine.Status.COMPLETE, result.status);
        assertArrayEquals(new int[] {0, 2}, result.matchingPages);
        assertFalse(result.truncated);
        assertEquals(3, pages.readCount);
        assertEquals(1, pages.closeCount);
    }

    @Test public void rejectsUnsafeOrEmptyQueriesWithoutReadingPages() {
        for (String query : new String[] {"", "  ", "bad\u0000query",
                "x".repeat(PdfReaderSearchEngine.MAX_QUERY_CHARACTERS + 1)}) {
            FakePages pages = new FakePages("text");
            PdfReaderSearchEngine.Result result = PdfReaderSearchEngine.search(pages, query);
            assertEquals(PdfReaderSearchEngine.Status.INVALID_QUERY, result.status);
            assertEquals(0, pages.readCount);
            assertEquals(1, pages.closeCount);
        }
    }

    @Test public void interruptionStopsBeforeAnotherPageIsRead() {
        FakePages pages = new FakePages("one", "two");
        Thread.currentThread().interrupt();
        try {
            PdfReaderSearchEngine.Result result = PdfReaderSearchEngine.search(pages, "one");
            assertEquals(PdfReaderSearchEngine.Status.CANCELLED, result.status);
            assertEquals(0, pages.readCount);
            assertEquals(1, pages.closeCount);
        } finally {
            Thread.interrupted();
        }
    }

    @Test public void findsEveryMatchWithItsRectanglesAcrossCaseAndLineBreaks() {
        // "an Apple" then "APPLE\npie": three characters per box column, one box per character.
        String text = "an Apple APPLE pie";
        float[] boxes = new float[text.length() * 4];
        for (int index = 0; index < text.length(); index++) {
            boolean secondLine = index >= 9;
            float left = (secondLine ? index - 9 : index) * 10f;
            float top = secondLine ? 40f : 10f;
            boolean separator = text.charAt(index) == ' ';
            boxes[index * 4] = separator ? Float.NaN : left;
            boxes[index * 4 + 1] = separator ? Float.NaN : top;
            boxes[index * 4 + 2] = separator ? Float.NaN : left + 9f;
            boxes[index * 4 + 3] = separator ? Float.NaN : top + 12f;
        }
        PositionedPages pages = new PositionedPages(
                new PdfReaderSearchEngine.PageText("nothing here", null),
                new PdfReaderSearchEngine.PageText(text, boxes));

        PdfReaderSearchEngine.Result result = PdfReaderSearchEngine.search(pages, "apple");

        assertEquals(PdfReaderSearchEngine.Status.COMPLETE, result.status);
        assertArrayEquals(new int[] {1}, result.matchingPages);
        assertEquals(2, result.matches.size());
        PdfReaderSearchEngine.Match first = result.matches.get(0);
        assertEquals(1, first.page);
        assertArrayEquals(new float[] {30f, 10f, 79f, 22f}, first.rects, 0.001f);
        PdfReaderSearchEngine.Match second = result.matches.get(1);
        assertArrayEquals(new float[] {0f, 40f, 49f, 52f}, second.rects, 0.001f);
    }

    @Test public void aMatchThatWrapsGetsOneRectanglePerLine() {
        // "red apple" with "red" on one line and "apple" on the next.
        String text = "red apple";
        float[] boxes = new float[text.length() * 4];
        for (int index = 0; index < text.length(); index++) {
            boolean second = index > 3;
            boxes[index * 4] = (second ? index - 4 : index) * 10f;
            boxes[index * 4 + 1] = second ? 30f : 0f;
            boxes[index * 4 + 2] = (second ? index - 4 : index) * 10f + 8f;
            boxes[index * 4 + 3] = second ? 42f : 12f;
        }
        boxes[3 * 4] = Float.NaN;
        PdfReaderSearchEngine.Result result = PdfReaderSearchEngine.search(
                new PositionedPages(new PdfReaderSearchEngine.PageText(text, boxes)), "red  apple");

        assertEquals(1, result.matches.size());
        assertEquals(2, result.matches.get(0).rectCount());
    }

    @Test public void stopsAtTheMatchLimitAndSaysSo() {
        String text = "a ".repeat(PdfReaderSearchEngine.MAX_MATCHES + 5);
        PdfReaderSearchEngine.Result result = PdfReaderSearchEngine.search(
                new PositionedPages(new PdfReaderSearchEngine.PageText(text, null)), "a");

        assertEquals(PdfReaderSearchEngine.Status.COMPLETE, result.status);
        assertEquals(PdfReaderSearchEngine.MAX_MATCHES, result.matches.size());
        assertTrue(result.truncated);
    }

    @Test public void occurrencesIndexTheOriginalText() {
        java.util.List<int[]> found = PdfReaderSearchEngine.occurrences("x  Hello\n world Hello", "hello world");
        assertEquals(1, found.size());
        assertArrayEquals(new int[] {3, 15}, found.get(0));
    }

    private static final class PositionedPages implements PdfReaderSearchEngine.PageTextSource {
        private final PdfReaderSearchEngine.PageText[] pages;

        PositionedPages(PdfReaderSearchEngine.PageText... pages) { this.pages = pages; }
        @Override public int pageCount() { return pages.length; }
        @Override public String textForPage(int page) { return pages[page].text; }
        @Override public PdfReaderSearchEngine.PageText pageText(int page) { return pages[page]; }
        @Override public void close() { }
    }

    private static final class FakePages implements PdfReaderSearchEngine.PageTextSource {
        private final String[] values;
        int readCount;
        int closeCount;

        FakePages(String... values) { this.values = values; }
        @Override public int pageCount() { return values.length; }
        @Override public String textForPage(int page) {
            readCount++;
            return values[page];
        }
        @Override public void close() { closeCount++; }
    }
}
