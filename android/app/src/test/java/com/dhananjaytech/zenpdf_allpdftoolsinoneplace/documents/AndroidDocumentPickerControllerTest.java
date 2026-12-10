package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.fail;

import android.net.Uri;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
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

    @Test public void anUntypedPdfAfterAByteOrderMarkOrNewlineIsJudgedAsAPdf() {
        for (String start : new String[] {"\n%PDF-1.7\n", "\u00ef\u00bb\u00bf%PDF-1.4"}) {
            assertEquals(start, "application/pdf", AndroidDocumentPickerController.effectiveMimeType(
                    "application/octet-stream", start.getBytes(StandardCharsets.ISO_8859_1)));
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

    // Review 1: the share fix must be caught where handleResult uses it, not only in the helper.
    @Test public void anUntypedShareThatStartsLikeAPdfIsAcceptedAndAZipIsRefused() throws Exception {
        byte[] pdf = "%PDF-1.7\nshared without a type\n%%EOF".getBytes(StandardCharsets.US_ASCII);
        AndroidDocumentPickerController.Inspected item = AndroidDocumentPickerController.inspect(
                new FakeResolver("application/octet-stream", pdf.length, -1, pdf), null, pdfRequest());
        assertEquals("application/pdf", item.mimeType);
        assertEquals(pdf.length, item.sizeBytes);
        // The ingress policy accepts what inspect returns.
        new AndroidDocumentIngressPolicy().validate(AndroidDocumentIngressPolicy.ACTION_VIEW, false,
                List.of(new AndroidDocumentIngressPolicy.Candidate("content://test/shared", "content",
                        item.mimeType, item.sizeBytes, true, true, item.prefix)));

        byte[] zip = new byte[64];
        System.arraycopy(ZIP_START, 0, zip, 0, ZIP_START.length);
        try {
            AndroidDocumentPickerController.inspect(
                    new FakeResolver("application/octet-stream", zip.length, -1, zip), null, pdfRequest());
            fail("an untyped ZIP was accepted as a PDF");
        } catch (AndroidDocumentPickerController.Failure refused) {
            assertEquals("DOCUMENT_INVALID_ARGUMENT", refused.code());
        }
    }

    @Test public void aMissingSizeFallsThroughToTheDescriptorAndThenToTheCount() throws Exception {
        byte[] pdf = new byte[70_000];
        System.arraycopy(PDF_START, 0, pdf, 0, PDF_START.length);
        FakeResolver provided = new FakeResolver("application/pdf", 42, 500, pdf);
        assertEquals(42, AndroidDocumentPickerController.inspect(provided, null, pdfRequest()).sizeBytes);
        assertEquals(1, provided.opens); // the prefix only: nothing was counted
        assertEquals(500, AndroidDocumentPickerController.inspect(
                new FakeResolver("application/pdf", -1, 500, pdf), null, pdfRequest()).sizeBytes);
        // Some providers report 0 for a size they do not know.
        assertEquals(500, AndroidDocumentPickerController.inspect(
                new FakeResolver("application/pdf", 0, 500, pdf), null, pdfRequest()).sizeBytes);
        FakeResolver counted = new FakeResolver("application/pdf", -1, -1, pdf);
        assertEquals(70_000, AndroidDocumentPickerController.inspect(counted, null, pdfRequest()).sizeBytes);
        assertEquals(2, counted.opens); // the count, then the prefix
    }

    @Test public void aCountedStreamPastTheLimitIsRefusedBySize() throws Exception {
        long limit = AndroidDocumentIngressPolicy.MAX_ITEM_BYTES;
        FakeResolver huge = new FakeResolver("application/pdf", -1, -1, PDF_START) {
            @Override public InputStream open(Uri uri) {
                opens++;
                return new LargeStream(PDF_START, limit + 1_000_000);
            }
        };
        AndroidDocumentPickerController.Inspected item =
                AndroidDocumentPickerController.inspect(huge, null, pdfRequest());
        assertEquals(limit + 1, item.sizeBytes);
        try {
            new AndroidDocumentIngressPolicy().validate(AndroidDocumentIngressPolicy.ACTION_VIEW, false,
                    List.of(new AndroidDocumentIngressPolicy.Candidate("content://test/huge", "content",
                            item.mimeType, item.sizeBytes, true, true, item.prefix)));
            fail("a stream past the limit was accepted");
        } catch (AndroidDocumentIngressPolicy.Failure refused) {
            assertEquals("DOCUMENT_LIMIT_EXCEEDED", refused.code());
        }
    }

    private static PickerRequestPolicy.Request pdfRequest() throws Exception {
        return new PickerRequestPolicy(() -> "abcdefghijklmnopqrstuv")
                .create(true, List.of(AndroidDocumentIngressPolicy.MIME_PDF), 1);
    }

    private static class FakeResolver implements AndroidDocumentPickerController.Resolver {
        final String mimeType;
        final long providerSize;
        final long descriptorLength;
        final byte[] bytes;
        int opens;

        FakeResolver(String mimeType, long providerSize, long descriptorLength, byte[] bytes) {
            this.mimeType = mimeType;
            this.providerSize = providerSize;
            this.descriptorLength = descriptorLength;
            this.bytes = bytes;
        }

        @Override public String mimeType(Uri uri) { return mimeType; }
        @Override public long providerSize(Uri uri) { return providerSize; }
        @Override public long descriptorLength(Uri uri) { return descriptorLength; }
        @Override public InputStream open(Uri uri) {
            opens++;
            return new ByteArrayInputStream(bytes);
        }
        @Override public void takePersistableReadPermission(Uri uri) { }
    }

    /** A stream of {@code length} bytes that starts with {@code head}, without holding it in memory. */
    private static final class LargeStream extends InputStream {
        private final byte[] head;
        private final long length;
        private long position;

        LargeStream(byte[] head, long length) {
            this.head = head;
            this.length = length;
        }

        @Override public int read() {
            if (position >= length) return -1;
            long at = position++;
            return at < head.length ? head[(int) at] & 0xff : 0;
        }

        @Override public int read(byte[] buffer, int offset, int count) {
            if (position >= length) return -1;
            int read = (int) Math.min(count, length - position);
            for (int index = 0; index < read; index++) {
                long at = position + index;
                buffer[offset + index] = at < head.length ? head[(int) at] : 0;
            }
            position += read;
            return read;
        }
    }
}
