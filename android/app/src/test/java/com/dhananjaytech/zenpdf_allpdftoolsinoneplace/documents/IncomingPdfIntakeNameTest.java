package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** A PDF opened from another app keeps the name that app gave it, made safe for storage. */
public final class IncomingPdfIntakeNameTest {
    @Test public void senderNamesBecomeSafePdfNames() {
        assertEquals("QA Form.pdf", IncomingPdfIntake.safeDisplayName("QA Form.pdf"));
        assertEquals("Invoice.pdf", IncomingPdfIntake.safeDisplayName("Invoice.PDF"));
        assertEquals("Invoice.pdf", IncomingPdfIntake.safeDisplayName("Invoice"));
        assertEquals("रिपोर्ट हिंदी नाम.pdf", IncomingPdfIntake.safeDisplayName("रिपोर्ट हिंदी नाम.pdf"));
        assertEquals("a-b-c.pdf", IncomingPdfIntake.safeDisplayName("a/b\\c.pdf"));
        assertEquals("trail.pdf", IncomingPdfIntake.safeDisplayName("trail..pdf"));
    }

    @Test public void unusableNamesFallBackToNoName() {
        assertNull(IncomingPdfIntake.safeDisplayName(null));
        assertNull(IncomingPdfIntake.safeDisplayName(""));
        assertNull(IncomingPdfIntake.safeDisplayName("   "));
        assertNull(IncomingPdfIntake.safeDisplayName(".pdf"));
        assertNull(IncomingPdfIntake.safeDisplayName(".."));
    }

    // A shared PDF with no usable name was kept in Recent, then refused by the reader (C-44).
    @Test public void aMissingOrUnusableNameFallsBackToTheTranslatedDocumentName() {
        assertEquals("Invoice.pdf", IncomingPdfIntake.nameToKeep("Invoice", "Dokument.pdf"));
        assertEquals("Dokument.pdf", IncomingPdfIntake.nameToKeep(null, "Dokument.pdf"));
        assertEquals("Dokument.pdf", IncomingPdfIntake.nameToKeep(" .pdf", "Dokument.pdf"));
        assertEquals("المستند.pdf", IncomingPdfIntake.nameToKeep("", "المستند.pdf"));
        assertNull(IncomingPdfIntake.nameToKeep(null, null));
    }

    // Another app could make PDF Chef import its own private copies through a stream extra (N-1).
    @Test public void ownAuthoritiesAndUngrantedStreamExtrasAreRefused() {
        assertTrue(IncomingPdfIntake.isOwnAuthority("com.dhananjaytech.pdfchef.fileprovider",
                "com.dhananjaytech.pdfchef"));
        assertTrue(IncomingPdfIntake.isOwnAuthority("com.dhananjaytech.pdfchef.debug.fileprovider",
                "com.dhananjaytech.pdfchef.debug"));
        // Another build of PDF Chef on the same phone is a separate app with its own grants.
        assertFalse(IncomingPdfIntake.isOwnAuthority("com.dhananjaytech.pdfchef.debug.fileprovider",
                "com.dhananjaytech.pdfchef"));
        assertFalse(IncomingPdfIntake.isOwnAuthority("com.android.providers.downloads.documents",
                "com.dhananjaytech.pdfchef"));
        assertFalse(IncomingPdfIntake.isOwnAuthority(null, "com.dhananjaytech.pdfchef"));

        assertEquals("clip", IncomingPdfIntake.sharedItem(null, "clip"));
        assertEquals("clip", IncomingPdfIntake.sharedItem("clip", "clip"));
        assertEquals("stream", IncomingPdfIntake.sharedItem("stream", null));
        assertNull(IncomingPdfIntake.sharedItem("stream", "clip"));
    }

    @Test public void longNamesAreShortenedButKeepTheirExtension() {
        String name = IncomingPdfIntake.safeDisplayName("x".repeat(400) + ".pdf");
        assertEquals(124, name.length());
        assertEquals(".pdf", name.substring(120));
    }

    // A long name cut through an emoji used to fail the storage check and fall back to no name.
    @Test public void longEmojiNamesAreShortenedWithoutSplittingACharacter() {
        // 87 emoji fill 174 UTF-16 units; one more would pass the 180-unit limit with ".pdf".
        assertEquals("a" + "📄".repeat(87) + ".pdf",
                IncomingPdfIntake.safeDisplayName("a" + "📄".repeat(200) + ".pdf"));
        assertEquals("📄".repeat(88) + ".pdf",
                IncomingPdfIntake.safeDisplayName("📄".repeat(200) + ".pdf"));
        String hindi = "रिपोर्ट".repeat(30);
        assertEquals(hindi.substring(0, hindi.offsetByCodePoints(0, 120)) + ".pdf",
                IncomingPdfIntake.safeDisplayName(hindi + ".pdf"));
    }

    // Cycle-3 QA: after the process was killed, reopening from Recents showed the first
    // outside PDF again because Android replays the task's VIEW intent.
    @Test public void aRecentsRelaunchIsNotANewHandover() {
        assertTrue(IncomingPdfIntake.isReplayedFromRecents(
                android.content.Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY
                        | android.content.Intent.FLAG_ACTIVITY_NEW_TASK));
        assertFalse(IncomingPdfIntake.isReplayedFromRecents(
                android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION));
    }
}
