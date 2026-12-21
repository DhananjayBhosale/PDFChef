package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents;

import java.io.IOException;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.FileTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Moves one file a private store cannot read out of that store's way.
 *
 * A leftover with an unknown name, or a marker whose contents cannot be decoded, used to fail
 * every later operation on the store. Such a file can never name a document, so it is moved to
 * {@code <store>/quarantine/} instead and the store keeps working. Only regular files are moved:
 * a directory or a link in a private store still fails closed. The folder keeps at most
 * {@link #MAXIMUM_KEPT} files: the oldest one makes room, so the newest leftover, the one most
 * likely to explain a problem, is never the one lost (20 Dec 2026 review). A leftover larger than
 * {@link #MAXIMUM_KEPT_BYTES} (a stray copy of a whole PDF in the reader's folder) is deleted
 * instead, so the folder stays small.
 */
public final class StorageQuarantine {
    public static final String DIRECTORY = "quarantine";
    static final int MAXIMUM_KEPT = 32;
    static final long MAXIMUM_KEPT_BYTES = 1024L * 1024L;
    /** Enough to see every kept file and a few strays, without listing an unbounded folder. */
    private static final int MAXIMUM_LISTED = MAXIMUM_KEPT * 4;

    private StorageQuarantine() {}

    public static void moveAside(Path storeRoot, Path file) throws IOException {
        if (storeRoot == null || file == null || Files.isSymbolicLink(file)
                || !Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException("unsafe");
        }
        if (Files.size(file) > MAXIMUM_KEPT_BYTES) {
            Files.delete(file);
            fsyncDirectory(file.getParent());
            return;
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
        makeRoom(quarantine);
        String name = file.getFileName().toString();
        if (name.length() > 96) name = name.substring(0, 96);
        Files.move(file, quarantine.resolve(UUID.randomUUID() + "-" + name),
                StandardCopyOption.ATOMIC_MOVE);
        fsyncDirectory(quarantine);
        fsyncDirectory(file.getParent());
    }

    /** Deletes the oldest kept files until one more fits. Only regular files are counted or deleted. */
    private static void makeRoom(Path quarantine) throws IOException {
        List<Path> kept = new ArrayList<>();
        try (var children = Files.list(quarantine)) {
            children.limit(MAXIMUM_LISTED).forEach(kept::add);
        }
        kept.removeIf(path -> Files.isSymbolicLink(path)
                || !Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS));
        if (kept.size() < MAXIMUM_KEPT) return;
        Map<Path, FileTime> modified = new HashMap<>();
        for (Path path : kept) {
            modified.put(path, Files.getLastModifiedTime(path, LinkOption.NOFOLLOW_LINKS));
        }
        kept.sort(Comparator.comparing((Path path) -> modified.get(path))
                .thenComparing(path -> path.getFileName().toString()));
        for (int index = 0; index <= kept.size() - MAXIMUM_KEPT; index++) {
            Files.deleteIfExists(kept.get(index));
        }
    }

    private static void fsyncDirectory(Path directory) throws IOException {
        try (FileChannel channel = FileChannel.open(directory, StandardOpenOption.READ)) {
            channel.force(true);
        }
    }
}
