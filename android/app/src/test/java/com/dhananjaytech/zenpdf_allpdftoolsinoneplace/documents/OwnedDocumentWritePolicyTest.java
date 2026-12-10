package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class OwnedDocumentWritePolicyTest {
    @Test public void displayNamesPreserveValidUnicodeButRejectMalformedUtf16() {
        assertTrue(OwnedDocumentWritePolicy.isValidDisplayName("Résumé 😀.pdf"));
        assertFalse(OwnedDocumentWritePolicy.isValidDisplayName("bad\ud800name"));
        assertFalse(OwnedDocumentWritePolicy.isValidDisplayName("bad\udc00name"));
    }

    @Test public void outputMimeSetIsClosed() {
        assertTrue(OwnedDocumentWritePolicy.isSupportedMimeType(OwnedDocumentWritePolicy.MIME_TEXT));
        assertTrue(OwnedDocumentWritePolicy.isSupportedMimeType(OwnedDocumentWritePolicy.MIME_WEBP));
        assertFalse(OwnedDocumentWritePolicy.isSupportedMimeType("text/html"));
    }

    // A shared PDF kept with a newline or byte-order mark before "%PDF-" is read back as the same
    // PDF it was accepted as (AndroidDocumentIngressPolicy.startsLikePdf).
    @Test public void aKeptPdfIsCheckedWithTheIngressHeaderRule() {
        byte[] newline = "\n%PDF-1.7".getBytes(java.nio.charset.StandardCharsets.ISO_8859_1);
        assertTrue(OwnedDocumentWritePolicy.hasValidMagic(OwnedDocumentWritePolicy.MIME_PDF, newline));
        byte[] html = "<html>%PDF-".getBytes(java.nio.charset.StandardCharsets.ISO_8859_1);
        assertFalse(OwnedDocumentWritePolicy.hasValidMagic(OwnedDocumentWritePolicy.MIME_PDF, html));
    }
}
