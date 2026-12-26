package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.Test;

/** Save and share both start from this copy, so a copy that is not whole must never pass as one. */
public final class DocumentSnapshotTest {
    private static final byte[] BYTES = new byte[200_000];

    @Test public void aWholeCopyReportsItsSizeAndChecksum() throws Exception {
        Path target = Files.createTempDirectory("snapshot").resolve("copy.snapshot");
        Files.write(target, new byte[] {9, 9, 9}); // left by a save that was cut off
        DocumentSnapshot copied = DocumentSnapshot.copy(source(BYTES.length), target, () -> false);
        assertArrayEquals(BYTES, Files.readAllBytes(target));
        assertEquals(BYTES.length, copied.size());
        assertEquals(PrivateFiles.hex(PrivateFiles.sha256().digest(BYTES)), copied.hash());
    }

    @Test public void aSourceThatStopsEarlyIsRefused() throws Exception {
        Path target = Files.createTempDirectory("snapshot").resolve("copy.snapshot");
        assertEquals("DOCUMENT_CORRUPT", assertThrows(OwnedDocumentWriter.Failure.class,
                () -> DocumentSnapshot.copy(source(BYTES.length - 1), target, () -> false)).code());
    }

    @Test public void aCancelledCopySaysSo() throws Exception {
        Path target = Files.createTempDirectory("snapshot").resolve("copy.snapshot");
        assertEquals("DOCUMENT_CANCELLED", assertThrows(OwnedDocumentWriter.Failure.class,
                () -> DocumentSnapshot.copy(source(BYTES.length), target, () -> true)).code());
    }

    /** Says it holds all of BYTES and gives only the first {@code readable} of them. */
    private static OwnedDocumentWriter.DocumentSource source(int readable) {
        return new OwnedDocumentWriter.DocumentSource() {
            @Override public String mimeType() { return AndroidDocumentIngressPolicy.MIME_PDF; }
            @Override public long sizeBytes() { return BYTES.length; }
            @Override public int read(long offset, byte[] target) {
                int count = Math.min(target.length, readable - (int) offset);
                System.arraycopy(BYTES, (int) offset, target, 0, count);
                return count;
            }
        };
    }
}
