package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents;

import java.io.IOException;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.UUID;

/**
 * Moves one file a private store cannot read out of that store's way.
 *
 * A leftover with an unknown name, or a marker whose contents cannot be decoded, used to fail
 * every later operation on the store. Such a file can never name a document, so it is moved to
 * {@code <store>/quarantine/} instead and the store keeps working. Only regular files are moved:
 * a directory or a link in a private store still fails closed. The folder keeps at most
 * {@link #MAXIMUM_KEPT} files; beyond that the leftover is deleted.
 */
public final class StorageQuarantine {
    public static final String DIRECTORY = "quarantine";
    static final int MAXIMUM_KEPT = 32;

    private StorageQuarantine() {}

    public static void moveAside(Path storeRoot, Path file) throws IOException {
        if (storeRoot == null || file == null || Files.isSymbolicLink(file)
                || !Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException("unsafe");
        }
        Path quarantine = storeRoot.resolve(DIRECTORY);
        if (!Files.exists(quarantine, LinkOption.NOFOLLOW_LINKS)) {
            Files.createDirectory(quarantine);
            fsyncDirectory(storeRoot);
        }
        if (Files.isSymbolicLink(quarantine)
                || !Files.isDirectory(quarantine, LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException("unsafe");
        }
        long kept;
        try (var children = Files.list(quarantine)) {
            kept = children.limit(MAXIMUM_KEPT).count();
        }
        if (kept >= MAXIMUM_KEPT) {
            Files.delete(file);
        } else {
            String name = file.getFileName().toString();
            if (name.length() > 96) name = name.substring(0, 96);
            Files.move(file, quarantine.resolve(UUID.randomUUID() + "-" + name),
                    StandardCopyOption.ATOMIC_MOVE);
            fsyncDirectory(quarantine);
        }
        fsyncDirectory(file.getParent());
    }

    private static void fsyncDirectory(Path directory) throws IOException {
        try (FileChannel channel = FileChannel.open(directory, StandardOpenOption.READ)) {
            channel.force(true);
        }
    }
}
