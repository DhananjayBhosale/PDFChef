package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

public final class PdfReaderBookmarksTest {
    @Test public void nestedEntriesBecomeAFlatListInThePdfsOrder() {
        FakeEntry first = new FakeEntry("Intro", 1);
        first.child = new FakeEntry("Scope", 2);
        first.child.next = new FakeEntry("Terms", 3);
        first.next = new FakeEntry("Timeline", 4);

        assertEquals(List.of("0 Intro 1", "1 Scope 2", "1 Terms 3", "0 Timeline 4"), read(first, 10));
        assertEquals(List.of(), read(null, 10));
    }

    @Test public void anEntryThatLeadsNowhereIsLeftOutAndItsChildrenTakeItsLevel() {
        FakeEntry website = new FakeEntry("Website", 0);
        website.child = new FakeEntry("Inside", 5);
        website.next = new FakeEntry("Past the end", 11);
        website.next.next = new FakeEntry("  \n ", 2);
        website.next.next.next = new FakeEntry(null, 2);
        website.next.next.next.next = new FakeEntry("Last", 10);

        assertEquals(List.of("0 Inside 5", "0 Last 10"), read(website, 10));
    }

    @Test public void anEntryThatCannotBeReadDoesNotStopTheOthers() {
        FakeEntry broken = new FakeEntry("Broken", 1);
        broken.unreadablePage = true;
        broken.next = new FakeEntry("Fine", 2);

        assertEquals(List.of("0 Fine 2"), read(broken, 10));
    }

    @Test(timeout = 5_000) public void anOutlineThatLoopsEnds() {
        FakeEntry first = new FakeEntry("One", 1);
        FakeEntry second = new FakeEntry("Two", 2);
        first.next = second;
        second.next = first;
        second.child = first;

        assertEquals(List.of("0 One 1", "0 Two 2"), read(first, 10));
    }

    @Test public void theListAndTheEntriesReadAreLimited() {
        FakeEntry shown = chain(PdfReaderBookmarks.MAX_BOOKMARKS + 5, 1);
        assertEquals(PdfReaderBookmarks.MAX_BOOKMARKS, read(shown, 10).size());

        FakeEntry dead = chain(PdfReaderBookmarks.MAX_ENTRIES_READ, 0);
        FakeEntry last = dead;
        while (last.next != null) last = last.next;
        last.next = new FakeEntry("Too far", 1);
        assertEquals(List.of(), read(dead, 10));
    }

    @Test public void depthAndShownLevelAreLimited() {
        FakeEntry top = new FakeEntry("Level", 1);
        FakeEntry deepest = top;
        for (int depth = 0; depth < PdfReaderBookmarks.MAX_DEPTH + 10; depth++) {
            deepest.child = new FakeEntry("Level", 1);
            deepest = deepest.child;
        }
        ArrayList<PdfReaderBookmarks.Bookmark> out = new ArrayList<>();
        PdfReaderBookmarks.flatten(top, 10, () -> true, out);

        assertEquals(PdfReaderBookmarks.MAX_DEPTH, out.size());
        assertEquals(PdfReaderBookmarks.MAX_LEVEL, out.get(out.size() - 1).level);
    }

    @Test public void readingStopsWhenItIsNoLongerWanted() {
        ArrayList<PdfReaderBookmarks.Bookmark> out = new ArrayList<>();
        PdfReaderBookmarks.flatten(chain(10, 1), 10, () -> out.size() < 3, out);
        assertEquals(3, out.size());
    }

    @Test public void titlesAreOneTrimmedLineOfLimitedLength() {
        assertEquals("Part 1 Start", PdfReaderBookmarks.cleanTitle("  Part\u00a01\r\n\t Start\u0000 "));
        assertEquals("", PdfReaderBookmarks.cleanTitle(null));
        assertEquals("مقدمة", PdfReaderBookmarks.cleanTitle(" مقدمة "));

        int limit = PdfReaderBookmarks.MAX_TITLE_LENGTH;
        assertEquals("x".repeat(limit), PdfReaderBookmarks.cleanTitle("x".repeat(limit + 50)));
        assertEquals("x".repeat(limit - 1), PdfReaderBookmarks.cleanTitle("x".repeat(limit - 1) + " y"));
        // The limit falls inside the emoji, which is then left out whole.
        assertEquals("x".repeat(limit - 1), PdfReaderBookmarks.cleanTitle("x".repeat(limit - 1) + "😀"));
    }

    @Test public void theCurrentBookmarkStartsLatestAtOrBeforeThePage() {
        List<PdfReaderBookmarks.Bookmark> bookmarks = List.of(
                new PdfReaderBookmarks.Bookmark("A", 3, 0),
                new PdfReaderBookmarks.Bookmark("B", 5, 1),
                new PdfReaderBookmarks.Bookmark("C", 5, 1),
                new PdfReaderBookmarks.Bookmark("Back to A", 3, 0));

        assertEquals(-1, PdfReaderBookmarks.currentIndex(bookmarks, 2));
        assertEquals(3, PdfReaderBookmarks.currentIndex(bookmarks, 4));
        assertEquals(2, PdfReaderBookmarks.currentIndex(bookmarks, 5));
        assertEquals(2, PdfReaderBookmarks.currentIndex(bookmarks, 90));
        assertEquals(-1, PdfReaderBookmarks.currentIndex(List.of(), 1));
    }

    @Test public void aTypedPageMustBeAPageOfThisFile() {
        assertEquals(1, PdfReaderBookmarks.parsePage("1", 36));
        assertEquals(36, PdfReaderBookmarks.parsePage(" 36 ", 36));
        assertEquals(7, PdfReaderBookmarks.parsePage("007", 36));
        for (String invalid : new String[] {"", " ", "0", "37", "-1", "1.5", "3a", "1 2",
                "999999999", "1000000000", "99999999999999999999"}) {
            assertEquals(invalid, 0, PdfReaderBookmarks.parsePage(invalid, 36));
        }
        assertEquals(0, PdfReaderBookmarks.parsePage(null, 36));
    }

    @Test public void digitsOfOtherScriptsAreNumbersToo() {
        assertEquals(12, PdfReaderBookmarks.parsePage("١٢", 36));
        assertEquals(12, PdfReaderBookmarks.parsePage("۱۲", 36));
        assertEquals(12, PdfReaderBookmarks.parsePage("१२", 36));
    }

    @Test public void onlyADocumentThatFitsInMemoryIsRead() {
        long large = 1024L * 1024L * 1024L;
        assertTrue(PdfReaderBookmarks.fits(1, large));
        assertTrue(PdfReaderBookmarks.fits(PdfReaderBookmarks.MAX_DOCUMENT_BYTES, large));
        assertFalse(PdfReaderBookmarks.fits(PdfReaderBookmarks.MAX_DOCUMENT_BYTES + 1, large));
        assertFalse(PdfReaderBookmarks.fits(0, large));
        assertFalse(PdfReaderBookmarks.fits(10_000, 29_999));
        assertTrue(PdfReaderBookmarks.fits(10_000, 30_000));
    }

    private static List<String> read(FakeEntry first, int pageCount) {
        ArrayList<PdfReaderBookmarks.Bookmark> out = new ArrayList<>();
        PdfReaderBookmarks.flatten(first, pageCount, () -> true, out);
        ArrayList<String> rows = new ArrayList<>();
        for (PdfReaderBookmarks.Bookmark bookmark : out) {
            rows.add(bookmark.level + " " + bookmark.title + " " + bookmark.page);
        }
        return rows;
    }

    private static FakeEntry chain(int length, int page) {
        FakeEntry first = new FakeEntry("Entry", page);
        FakeEntry last = first;
        for (int index = 1; index < length; index++) {
            last.next = new FakeEntry("Entry", page);
            last = last.next;
        }
        return first;
    }

    private static final class FakeEntry implements PdfReaderBookmarks.Entry {
        private final String title;
        private final int page;
        private boolean unreadablePage;
        private FakeEntry child;
        private FakeEntry next;

        FakeEntry(String title, int page) {
            this.title = title;
            this.page = page;
        }

        @Override public Object identity() { return this; }
        @Override public String title() { return title; }
        @Override public int page() throws Exception {
            if (unreadablePage) throw new java.io.IOException("damaged");
            return page;
        }
        @Override public PdfReaderBookmarks.Entry firstChild() { return child; }
        @Override public PdfReaderBookmarks.Entry nextSibling() { return next; }
    }
}
