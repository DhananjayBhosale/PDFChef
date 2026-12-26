package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** The file work that every private store of this app shares. Links are never followed. */
public final class PrivateFiles {
    private PrivateFiles() { }

    /** The child of this folder with this name; a name that leads anywhere else is refused. */
    public static Path direct(Path parent, String name) throws IOException {
        Path normalized = parent.toAbsolutePath().normalize();
        Path child = normalized.resolve(name).normalize();
        if (!normalized.equals(child.getParent())) throw new IOException("unsafe");
        return child;
    }

    public static Path existingDirectory(Path path) throws IOException {
        Path normalized = path.toAbsolutePath().normalize();
        if (Files.isSymbolicLink(normalized)
                || !Files.isDirectory(normalized, LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException("unsafe");
        }
        return normalized.toRealPath(LinkOption.NOFOLLOW_LINKS);
    }

    public static Path ensureDirectory(Path parent, String name) throws IOException {
        Path child = direct(parent, name);
        if (!Files.exists(child, LinkOption.NOFOLLOW_LINKS)) {
            Files.createDirectory(child);
            fsyncDirectory(parent);
        }
        return existingDirectory(child);
    }

    public static BasicFileAttributes attributes(Path path) throws IOException {
        return Files.readAttributes(path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
    }

    /** An ordinary file, of this size unless {@code expectedSize} is negative. */
    static void requireRegular(Path path, long expectedSize) throws IOException {
        BasicFileAttributes attributes = attributes(path);
        if (Files.isSymbolicLink(path) || !attributes.isRegularFile()
                || (expectedSize >= 0 && attributes.size() != expectedSize)) {
            throw new IOException("unsafe");
        }
    }

    public static void fsyncDirectory(Path directory) throws IOException {
        try (FileChannel channel = FileChannel.open(directory, StandardOpenOption.READ)) {
            channel.force(true);
        }
    }

    /** Removes this one file if it is an ordinary file; a failure is left for the next cleanup. */
    static void deleteExact(Path path) {
        if (path == null) return;
        try {
            if (!Files.isSymbolicLink(path)
                    && Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) {
                Files.deleteIfExists(path);
            }
        } catch (IOException | SecurityException ignored) { }
    }

    static void writeForced(Path path, byte[] bytes) throws IOException {
        try (FileChannel channel = FileChannel.open(path,
                StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)) {
            ByteBuffer buffer = ByteBuffer.wrap(bytes);
            while (buffer.hasRemaining()) channel.write(buffer);
            channel.force(true);
        }
    }

    static void atomicMoveNew(Path source, Path target) throws IOException {
        Files.move(source, target, StandardCopyOption.ATOMIC_MOVE);
    }

    /** Puts these bytes in the place of the target, all or nothing. */
    static void publishReplace(Path target, byte[] bytes) throws IOException {
        Path temp = direct(target.getParent(), target.getFileName() + ".tmp");
        deleteExact(temp);
        writeForced(temp, bytes);
        try {
            Files.move(temp, target, StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING);
        } catch (AtomicMoveNotSupportedException failure) {
            deleteExact(temp);
            throw failure;
        }
    }

    static byte[] readRecord(Path path, int maximumBytes) throws IOException {
        requireRegular(path, -1);
        long size = Files.size(path);
        if (size <= 0 || size > maximumBytes) throw new IOException("record");
        return Files.readAllBytes(path);
    }

    static void writeAscii(DataOutputStream output, String value) throws IOException {
        byte[] bytes = value.getBytes(StandardCharsets.US_ASCII);
        if (bytes.length > 255 || !value.equals(new String(bytes, StandardCharsets.US_ASCII))) {
            throw new IOException("field");
        }
        output.writeByte(bytes.length);
        output.write(bytes);
    }

    /** No record holds an empty text, so an empty one means the record is damaged. */
    static String readAscii(DataInputStream input, int maximum) throws IOException {
        int length = input.readUnsignedByte();
        if (length == 0 || length > maximum) throw new IOException("field");
        byte[] bytes = new byte[length];
        input.readFully(bytes);
        for (byte value : bytes) if (value < 0) throw new IOException("field");
        return new String(bytes, StandardCharsets.US_ASCII);
    }

    static MessageDigest sha256() throws IOException {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException impossible) {
            throw new IOException(impossible);
        }
    }

    static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) {
            result.append(Character.forDigit((value >> 4) & 0xf, 16));
            result.append(Character.forDigit(value & 0xf, 16));
        }
        return result.toString();
    }
}
