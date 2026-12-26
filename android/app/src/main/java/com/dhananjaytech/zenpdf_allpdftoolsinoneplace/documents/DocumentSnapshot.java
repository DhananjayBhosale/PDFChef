package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents;

import static com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents.PrivateFiles.*;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;

/** The size and checksum of a private copy that a save or a share is made from. */
record DocumentSnapshot(long size, String hash) {
    private static final int WINDOW_BYTES = 64 * 1024;

    /** Copies the document to this file, which is on the disk when this returns. */
    static DocumentSnapshot copy(OwnedDocumentWriter.DocumentSource source, Path target,
            OwnedPendingImportStore.CancellationSignal cancellation)
            throws IOException, OwnedDocumentWriter.Failure {
        deleteExact(target);
        MessageDigest digest = sha256();
        byte[] bytes = new byte[WINDOW_BYTES];
        long total = 0;
        try (FileChannel output = FileChannel.open(target,
                StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)) {
            while (total < source.sizeBytes()) {
                OwnedDocumentWriter.checkCancelled(cancellation);
                int wanted = (int) Math.min(bytes.length, source.sizeBytes() - total);
                byte[] window = wanted == bytes.length ? bytes : new byte[wanted];
                int read = source.read(total, window);
                if (read <= 0 || read > wanted) throw OwnedDocumentWriter.corrupt();
                ByteBuffer buffer = ByteBuffer.wrap(window, 0, read);
                while (buffer.hasRemaining()) output.write(buffer);
                digest.update(window, 0, read);
                total += read;
            }
            output.force(true);
        }
        fsyncDirectory(target.getParent());
        return new DocumentSnapshot(total, hex(digest.digest()));
    }
}
