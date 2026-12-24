package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;

import org.junit.Before;
import org.junit.Test;

public final class PdfReaderPlacesTest {
    @Before public void startEmpty() {
        PdfReaderPlaces.clearForTest();
    }

    @Test public void theSameDocumentOpensOnThePageItWasLeftOn() {
        String key = PdfReaderPlaces.key("a1_7", 2048);
        assertEquals(0, PdfReaderPlaces.recall(key));
        PdfReaderPlaces.remember(key, 14);
        PdfReaderPlaces.remember(key, 9);
        assertEquals(9, PdfReaderPlaces.recall(PdfReaderPlaces.key("a1_7", 2048)));
        // Another file, or another version of the same one, is another document.
        assertNotEquals(key, PdfReaderPlaces.key("a1_7", 2049));
        assertEquals(0, PdfReaderPlaces.recall(PdfReaderPlaces.key("a1_8", 2048)));
    }

    @Test public void pageOneIsNotKept() {
        PdfReaderPlaces.remember("one", 14);
        PdfReaderPlaces.remember("one", 1);
        assertEquals(0, PdfReaderPlaces.recall("one"));
    }

    @Test public void aForgottenDocumentHasNoPlace() {
        PdfReaderPlaces.remember("one", 14);
        PdfReaderPlaces.forget("one");
        assertEquals(0, PdfReaderPlaces.recall("one"));
    }

    @Test public void theDocumentUsedLongestAgoIsDroppedFirst() {
        for (int index = 0; index < PdfReaderPlaces.MAX_PLACES; index++) {
            PdfReaderPlaces.remember("document " + index, index + 2);
        }
        PdfReaderPlaces.remember("document 0", 30);
        PdfReaderPlaces.remember("one more", 5);

        assertEquals(30, PdfReaderPlaces.recall("document 0"));
        assertEquals(0, PdfReaderPlaces.recall("document 1"));
        assertEquals(4, PdfReaderPlaces.recall("document 2"));
        assertEquals(5, PdfReaderPlaces.recall("one more"));
    }
}
