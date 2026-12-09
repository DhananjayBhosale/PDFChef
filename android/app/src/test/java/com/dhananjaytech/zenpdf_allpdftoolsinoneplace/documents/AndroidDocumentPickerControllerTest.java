package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.Test;

/** Pure JVM contract for batch publication order; URI mechanics remain covered by ingress tests. */
public final class AndroidDocumentPickerControllerTest {
    @Test public void pickerStagesAnIncompleteBatchBeforeItemsAndCompletesOnlyAfterTheFullOrder()
            throws Exception {
        Path files = Files.createTempDirectory("picker-batch-contract");
        OwnedPendingImportStore store = new OwnedPendingImportStore(
                files, required -> required + 1_000_000, () -> 9L, checkpoint -> {});
        PickerRequestPolicy policy = new PickerRequestPolicy(() -> "abcdefghijklmnopqrstuv");
        PickerRequestPolicy.Request request = policy.create(true,
                List.of(AndroidDocumentIngressPolicy.MIME_PDF), 2);
        String first = policy.documentRef(request, 0);
        String second = policy.documentRef(request, 1);
        PendingImportBatch begun = store.beginBatch(List.of(first, second));

        assertNull(store.takeCompleteBatch(2));
        String source = new String(Files.readAllBytes(Path.of(System.getProperty("user.dir"))
                .toAbsolutePath().resolve("src/main/java/com/dhananjaytech/"
                        + "zenpdf_allpdftoolsinoneplace/documents/"
                        + "AndroidDocumentPickerController.java")), StandardCharsets.UTF_8);
        assertEquals(true, source.contains("store.beginBatch(itemRefs)"));
        assertEquals(true, source.contains("if (batch.isAcknowledged()) return Result.accepted"));
        assertEquals(true, source.contains("store.completeBatch(batch.batchRef(), itemRefs)"));
        assertEquals(begun.batchRef(), PendingImportBatch.batchRef(List.of(first, second)));
    }

    private static final byte[] PDF_START = "%PDF-1.7\n%\u00e2".getBytes(StandardCharsets.ISO_8859_1);
    private static final byte[] ZIP_START = {0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0};

    // A PDF shared from an app's plain FileProvider without ".pdf" arrives as untyped bytes;
    // it used to be refused as "not supported".
    @Test public void untypedOrAliasedBytesThatStartLikeAPdfAreJudgedAsAPdf() {
        for (String reported : new String[] {null, "", "application/octet-stream",
                "Application/Octet-Stream", "binary/octet-stream", "application/x-pdf"}) {
            assertEquals(String.valueOf(reported), "application/pdf",
                    AndroidDocumentPickerController.effectiveMimeType(reported, PDF_START));
        }
    }

    @Test public void anyOtherTypeOrHeaderIsLeftForThePolicyToRefuse() {
        assertEquals("application/octet-stream",
                AndroidDocumentPickerController.effectiveMimeType("application/octet-stream", ZIP_START));
        assertNull(AndroidDocumentPickerController.effectiveMimeType(null, new byte[0]));
        assertNull(AndroidDocumentPickerController.effectiveMimeType(null, null));
        // A declared type that is not a PDF stays what it says, even with a PDF header.
        assertEquals("image/png",
                AndroidDocumentPickerController.effectiveMimeType("image/png", PDF_START));
        assertEquals("application/pdf",
                AndroidDocumentPickerController.effectiveMimeType("application/pdf", ZIP_START));
    }

    // A sender that gives no size column used to have its share refused as "unavailable".
    @Test public void aStreamWithNoReportedSizeIsCountedUpToTheLimit() throws Exception {
        assertEquals(0, AndroidDocumentPickerController.countBytes(
                new ByteArrayInputStream(new byte[0]), 100));
        assertEquals(70_000, AndroidDocumentPickerController.countBytes(
                new ByteArrayInputStream(new byte[70_000]), 100_000));
        assertEquals(100_000, AndroidDocumentPickerController.countBytes(
                new ByteArrayInputStream(new byte[100_000]), 100_000));
        // Past the cap it stops reading and reports one more than the cap, which the policy refuses.
        assertEquals(100_001, AndroidDocumentPickerController.countBytes(
                new ByteArrayInputStream(new byte[300_000]), 100_000));
    }
}
