package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents;

import static com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents.PrivateFiles.*;

import android.content.Context;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.legacy.LegacyIndexRecord;
import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Read-only access to files of the old app, by opaque reference, never by address. */
public final class LegacyDocumentOpenResolver {
    static final int MAXIMUM_COLLECTION_ITEMS = 300;
    static final long MAXIMUM_COLLECTION_BYTES = OwnedDocumentWriter.MAXIMUM_FILE_BYTES;
    private static final Pattern REF = Pattern.compile("a1_([1-9][0-9]{0,15})");

    private final File filesDir;
    private final BoundedDocumentReader reader;
    private final SourceObserver sourceObserver;

    public LegacyDocumentOpenResolver(Context context) {
        this(Objects.requireNonNull(context).getApplicationContext().getFilesDir(),
                new BoundedDocumentReader());
    }

    LegacyDocumentOpenResolver(File filesDir) {
        this(filesDir, new BoundedDocumentReader());
    }

    LegacyDocumentOpenResolver(File filesDir, BoundedDocumentReader reader) {
        this(filesDir, reader, ignored -> {});
    }

    LegacyDocumentOpenResolver(File filesDir, BoundedDocumentReader reader,
            SourceObserver sourceObserver) {
        this.filesDir = Objects.requireNonNull(filesDir);
        this.reader = Objects.requireNonNull(reader);
        this.sourceObserver = Objects.requireNonNull(sourceObserver);
    }

    public BoundedDocumentReader.Chunk readChunk(String ref, long offset, int length)
            throws Failure {
        long id = parseRef(ref);
        if (offset < 0 || offset > LegacyIndexRecord.MAXIMUM_SAFE_INTEGER
                || length < 1 || length > BoundedDocumentReader.MAXIMUM_CHUNK_BYTES) {
            throw invalid();
        }

        Resolved resolved = resolve(id);
        try {
            return reader.read(resolved.path, resolved.identity, offset, length);
        } catch (IllegalArgumentException invalid) {
            throw invalid();
        } catch (BoundedDocumentReader.UnsafeReadException unsafe) {
            throw unsafe();
        } catch (IOException unavailable) {
            throw unavailable();
        }
    }

    /** Opens one identity-pinned native source so a private snapshot resolves the ref only once. */
    OwnedDocumentWriter.DocumentSource openPdfSource(String ref) throws Failure {
        Resolved resolved = resolve(parseRef(ref));
        if (!AndroidDocumentIngressPolicy.MIME_PDF.equals(resolved.mimeType)) throw invalid();
        return new PinnedSource(
                resolved.path, resolved.identity, resolved.mimeType, sourceObserver);
    }

    /** Opens one bounded, immediate, identity-pinned legacy collection for native delivery. */
    CollectionSource openCollection(String ref) throws Failure {
        long id = parseRef(ref);
        RecordResolution resolution = resolveRecord(id);
        LegacyIndexRecord record = resolution.record;
        if (!record.collection) throw invalid();
        Path directory = resolveCollectionDirectory(resolution.root, record.storedFileName);
        try {
            BasicFileAttributes directoryIdentity = attributes(directory);
            ArrayList<CollectionItem> items = new ArrayList<>();
            List<Path> children;
            try { children = boundedChildren(directory); }
            catch (CollectionTooLargeException failure) { throw collectionLimit(); }
            for (Path path : children) {
                items.add(collectionItem(directory, path));
            }
            if (items.isEmpty()) throw collectionEmpty();
            long aggregate = 0;
            for (CollectionItem item : items) {
                if (aggregate > MAXIMUM_COLLECTION_BYTES - item.identity.size) {
                    throw collectionLimit();
                }
                aggregate += item.identity.size;
            }
            boolean images = items.stream().allMatch(item -> item.mimeType.startsWith("image/"));
            String common = commonMime(items);
            String actualMime = images ? (common.isEmpty() ? "image/*" : common) : common;
            if (actualMime.isEmpty()) throw corrupt();
            return new CollectionSource(directory, directoryIdentity, List.copyOf(items),
                    aggregate, actualMime);
        } catch (Failure failure) {
            throw failure;
        } catch (NoSuchFileException disappeared) {
            throw unsafe();
        } catch (IOException | SecurityException failure) {
            throw unavailable();
        }
    }

    private Resolved resolve(long id) throws Failure {
        RecordResolution resolution = resolveRecord(id);
        Path root = resolution.root;
        LegacyIndexRecord record = resolution.record;
        if (record.collection) throw collection();
        Path processed = root.resolve("processed");
        if (!Files.exists(processed, LinkOption.NOFOLLOW_LINKS)) throw missing();
        try {
            if (Files.isSymbolicLink(processed)
                    || !Files.isDirectory(processed, LinkOption.NOFOLLOW_LINKS)) throw unsafe();
            Path canonicalProcessed = processed.toRealPath(LinkOption.NOFOLLOW_LINKS);
            Path candidate = canonicalProcessed.resolve(record.storedFileName).normalize();
            if (!canonicalProcessed.equals(candidate.getParent())) throw unsafe();
            if (!Files.exists(candidate, LinkOption.NOFOLLOW_LINKS)) throw missing();
            if (Files.isSymbolicLink(candidate)) throw unsafe();
            if (!Files.isRegularFile(candidate, LinkOption.NOFOLLOW_LINKS)
                    || !Files.isReadable(candidate)) throw unavailable();
            Path canonicalCandidate = candidate.toRealPath(LinkOption.NOFOLLOW_LINKS);
            if (!canonicalProcessed.equals(canonicalCandidate.getParent())) throw unsafe();
            BoundedDocumentReader.Identity identity = reader.identity(canonicalCandidate);
            return new Resolved(canonicalCandidate, identity, openingMimeType(record));
        } catch (Failure failure) {
            throw failure;
        } catch (BoundedDocumentReader.UnsafeReadException failure) {
            throw unsafe();
        } catch (NoSuchFileException disappeared) {
            throw unsafe();
        } catch (IOException | SecurityException failure) {
            throw unavailable();
        }
    }

    private RecordResolution resolveRecord(long id) throws Failure {
        Path root = requireFilesRoot();
        Path index = root.resolve("processed_index.json");
        if (!Files.exists(index, LinkOption.NOFOLLOW_LINKS)) throw missing();
        if (Files.isSymbolicLink(index)
                || !Files.isRegularFile(index, LinkOption.NOFOLLOW_LINKS)) throw corrupt();
        byte[] indexBytes;
        try {
            indexBytes = readStableIndex(index);
        } catch (NoSuchFileException disappeared) {
            throw unsafe();
        } catch (UnsafeIndexException unsafe) {
            throw unsafe();
        } catch (IOException failure) {
            throw corrupt();
        }

        Lookup lookup;
        try {
            lookup = find(indexBytes, id);
        } catch (IOException failure) {
            throw corrupt();
        }
        if (lookup.matchCount == 0) throw missing();
        if (lookup.matchCount != 1 || lookup.record == null || !lookup.record.schemaValid) {
            throw corrupt();
        }
        if (!lookup.record.hasCollection) {
            inferLegacyKind(root, lookup.record);
        }
        return new RecordResolution(root, lookup.record);
    }

    /**
     * The earliest Kotlin history records did not carry an explicit collection bit.
     * Resolve only the exact managed child without following links; this keeps old
     * multi-file results openable without trusting a name or walking their tree.
     */
    private static void inferLegacyKind(Path root, LegacyIndexRecord record) throws Failure {
        try {
            Path processed = root.resolve("processed");
            if (!Files.exists(processed, LinkOption.NOFOLLOW_LINKS)) throw missing();
            if (Files.isSymbolicLink(processed)
                    || !Files.isDirectory(processed, LinkOption.NOFOLLOW_LINKS)) throw unsafe();
            Path canonicalProcessed = processed.toRealPath(LinkOption.NOFOLLOW_LINKS);
            Path candidate = canonicalProcessed.resolve(record.storedFileName).normalize();
            if (!canonicalProcessed.equals(candidate.getParent())) throw unsafe();
            if (!Files.exists(candidate, LinkOption.NOFOLLOW_LINKS)) throw missing();
            if (Files.isSymbolicLink(candidate)) throw unsafe();
            boolean directory = Files.isDirectory(candidate, LinkOption.NOFOLLOW_LINKS);
            boolean file = Files.isRegularFile(candidate, LinkOption.NOFOLLOW_LINKS);
            if (!directory && !file) throw unavailable();
            Path canonicalCandidate = candidate.toRealPath(LinkOption.NOFOLLOW_LINKS);
            if (!canonicalProcessed.equals(canonicalCandidate.getParent())) throw unsafe();
            record.collection = directory;
        } catch (Failure failure) {
            throw failure;
        } catch (NoSuchFileException disappeared) {
            throw unsafe();
        } catch (IOException | SecurityException failure) {
            throw unavailable();
        }
    }

    private Path resolveCollectionDirectory(Path root, String storedFileName) throws Failure {
        try {
            Path processed = root.resolve("processed");
            if (Files.isSymbolicLink(processed)
                    || !Files.isDirectory(processed, LinkOption.NOFOLLOW_LINKS)) throw unsafe();
            Path canonicalProcessed = processed.toRealPath(LinkOption.NOFOLLOW_LINKS);
            Path candidate = canonicalProcessed.resolve(storedFileName).normalize();
            if (!canonicalProcessed.equals(candidate.getParent())) throw unsafe();
            if (!Files.exists(candidate, LinkOption.NOFOLLOW_LINKS)) throw missing();
            if (Files.isSymbolicLink(candidate)
                    || !Files.isDirectory(candidate, LinkOption.NOFOLLOW_LINKS)) throw unsafe();
            Path canonical = candidate.toRealPath(LinkOption.NOFOLLOW_LINKS);
            if (!canonicalProcessed.equals(canonical.getParent())) throw unsafe();
            return canonical;
        } catch (Failure failure) { throw failure; }
        catch (NoSuchFileException disappeared) { throw unsafe(); }
        catch (IOException | SecurityException failure) { throw unavailable(); }
    }

    private CollectionItem collectionItem(Path root, Path candidate) throws IOException {
        if (!root.equals(candidate.toAbsolutePath().normalize().getParent())
                || Files.isSymbolicLink(candidate)
                || !Files.isRegularFile(candidate, LinkOption.NOFOLLOW_LINKS)
                || !Files.isReadable(candidate)) throw new IOException("unsafe collection item");
        Path canonical = candidate.toRealPath(LinkOption.NOFOLLOW_LINKS);
        if (!root.equals(canonical.getParent())) throw new IOException("escaped collection item");
        String name = candidate.getFileName().toString();
        String mimeType = mimeType(name);
        if (!LegacyIndexRecord.isBasename(name)
                || !com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader.PdfReaderLaunchContract
                    .isSafeDisplayName(name)
                || !AndroidDocumentIngressPolicy.isSupportedMimeType(mimeType)) {
            throw new IOException("unsupported collection item");
        }
        BoundedDocumentReader.Identity identity;
        try { identity = reader.identity(canonical); }
        catch (BoundedDocumentReader.UnsafeReadException failure) {
            throw new IOException("unsafe collection item", failure);
        }
        if (identity.size <= 0 || identity.size > OwnedDocumentWriter.MAXIMUM_FILE_BYTES) {
            throw new IOException("collection item size");
        }
        try {
            BoundedDocumentReader.Chunk prefix = reader.read(canonical, identity, 0,
                    (int) Math.min(16L, identity.size));
            new AndroidDocumentIngressPolicy().validateMagic(mimeType, prefix.bytes());
        } catch (BoundedDocumentReader.UnsafeReadException
                | AndroidDocumentIngressPolicy.Failure failure) {
            throw new IOException("invalid collection item", failure);
        }
        return new CollectionItem(canonical, identity, name, mimeType);
    }

    private static List<Path> boundedChildren(Path directory) throws IOException {
        ArrayList<Path> paths = new ArrayList<>(MAXIMUM_COLLECTION_ITEMS + 1);
        try (var children = Files.list(directory)) {
            children.limit(MAXIMUM_COLLECTION_ITEMS + 1L).forEach(paths::add);
        }
        if (paths.size() > MAXIMUM_COLLECTION_ITEMS) throw new CollectionTooLargeException();
        paths.sort(Comparator.comparing(path -> path.getFileName().toString()));
        return List.copyOf(paths);
    }

    private static String commonMime(List<CollectionItem> items) {
        String first = items.get(0).mimeType;
        return items.stream().allMatch(item -> first.equals(item.mimeType)) ? first : "";
    }

    private static String mimeType(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".pdf")) return AndroidDocumentIngressPolicy.MIME_PDF;
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
            return AndroidDocumentIngressPolicy.MIME_JPEG;
        }
        if (lower.endsWith(".png")) return AndroidDocumentIngressPolicy.MIME_PNG;
        if (lower.endsWith(".heic") || lower.endsWith(".heif")) {
            return AndroidDocumentIngressPolicy.MIME_HEIC;
        }
        if (lower.endsWith(".docx")) return AndroidDocumentIngressPolicy.MIME_DOCX;
        if (lower.endsWith(".pptx")) return AndroidDocumentIngressPolicy.MIME_PPTX;
        return "";
    }

    /** The type the old app wrote down, or the one its file name says; null when neither is known. */
    private static String openingMimeType(LegacyIndexRecord record) {
        if (record.mimeType != null) return record.mimeType;
        String inferred = mimeType(record.storedFileName);
        return inferred.isEmpty() ? null : inferred;
    }

    private Path requireFilesRoot() throws Failure {
        Path root = filesDir.toPath().toAbsolutePath().normalize();
        try {
            if (Files.isSymbolicLink(root)
                    || !Files.isDirectory(root, LinkOption.NOFOLLOW_LINKS)) throw unsafe();
            return root.toRealPath(LinkOption.NOFOLLOW_LINKS);
        } catch (Failure failure) {
            throw failure;
        } catch (IOException | SecurityException failure) {
            throw unsafe();
        }
    }

    private static long parseRef(String ref) throws Failure {
        if (ref == null) throw invalid();
        Matcher matcher = REF.matcher(ref);
        if (!matcher.matches()) throw invalid();
        try {
            long id = Long.parseLong(matcher.group(1));
            if (id < 1 || id > LegacyIndexRecord.MAXIMUM_SAFE_INTEGER || !ref.equals("a1_" + id)) throw invalid();
            return id;
        } catch (NumberFormatException failure) {
            throw invalid();
        }
    }

    private static byte[] readStableIndex(Path path) throws IOException {
        if (Files.isSymbolicLink(path)
                || !Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) {
            throw new UnsafeIndexException();
        }
        BasicFileAttributes before = attributes(path);
        if (before.size() > LegacyIndexRecord.MAXIMUM_INDEX_BYTES) throw new IOException("Index too large");
        byte[] bytes;
        try (FileChannel channel = FileChannel.open(
                path, StandardOpenOption.READ, LinkOption.NOFOLLOW_LINKS)) {
            BasicFileAttributes afterOpen = attributes(path);
            requireSame(before, afterOpen);
            bytes = readBounded(channel);
            BasicFileAttributes afterRead = attributes(path);
            requireSame(afterOpen, afterRead);
        }
        return bytes;
    }

    private static byte[] readBounded(FileChannel channel) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        ByteBuffer buffer = ByteBuffer.allocate(8192);
        long total = 0;
        while (true) {
            int read = channel.read(buffer);
            if (read < 0) break;
            if (read == 0) continue;
            total += read;
            if (total > LegacyIndexRecord.MAXIMUM_INDEX_BYTES) throw new IOException("Index too large");
            output.write(buffer.array(), 0, read);
            buffer.clear();
        }
        return output.toByteArray();
    }

    private static Lookup find(byte[] bytes, long targetId) throws IOException {
        String raw = LegacyIndexRecord.decodeUtf8(bytes);
        if (raw.isBlank()) throw new IOException("Blank index");
        try (JsonReader source = LegacyIndexRecord.strictReader(raw, LegacyIndexRecord.MAXIMUM_JSON_NESTING)) {
            if (source.peek() != JsonToken.BEGIN_ARRAY) throw new IOException("Invalid index");
            source.beginArray();
            int sourceCount = 0;
            int matches = 0;
            LegacyIndexRecord match = null;
            while (source.hasNext()) {
                if (++sourceCount > LegacyIndexRecord.MAXIMUM_RECORDS) throw new IOException("Index limit");
                LegacyIndexRecord record = new LegacyIndexRecord();
                record.readFrom(source);
                if (record.id != null && record.id == targetId) {
                    matches++;
                    if (matches == 1) match = record;
                }
            }
            source.endArray();
            if (source.peek() != JsonToken.END_DOCUMENT) throw new IOException("Trailing data");
            return new Lookup(matches, match);
        }
    }

    private static void requireSame(BasicFileAttributes first, BasicFileAttributes second)
            throws UnsafeIndexException {
        if (!Objects.equals(first.fileKey(), second.fileKey())
                || first.size() != second.size()
                || !first.lastModifiedTime().equals(second.lastModifiedTime())
                || !first.creationTime().equals(second.creationTime())) {
            throw new UnsafeIndexException();
        }
    }

    private static Failure invalid() {
        return new Failure("LEGACY_DOCUMENT_INVALID_ARGUMENT", "The document request is invalid.");
    }
    private static Failure missing() {
        return new Failure("LEGACY_DOCUMENT_NOT_FOUND", "The document was not found.");
    }
    private static Failure corrupt() {
        return new Failure("LEGACY_DOCUMENT_CORRUPT", "The document index is corrupt.");
    }
    private static Failure unavailable() {
        return new Failure("LEGACY_DOCUMENT_UNAVAILABLE", "The document is unavailable.");
    }
    private static Failure unsafe() {
        return new Failure("LEGACY_DOCUMENT_UNSAFE_STATE", "The document state is unsafe.");
    }
    private static Failure collection() {
        return new Failure("LEGACY_DOCUMENT_COLLECTION_UNSUPPORTED",
                "Collections cannot be read as documents.");
    }
    private static Failure collectionEmpty() {
        return new Failure("LEGACY_DOCUMENT_CORRUPT", "The document index is corrupt.");
    }
    private static Failure collectionLimit() {
        return new Failure("LEGACY_DOCUMENT_LIMIT_EXCEEDED", "The document limit was exceeded.");
    }

    public static final class Failure extends Exception {
        private final String code;
        private Failure(String code, String message) {
            super(message);
            this.code = code;
        }
        public String code() { return code; }
    }

    private static final class Lookup {
        final int matchCount;
        final LegacyIndexRecord record;
        Lookup(int matchCount, LegacyIndexRecord record) {
            this.matchCount = matchCount;
            this.record = record;
        }
    }

    private static final class Resolved {
        final Path path;
        final BoundedDocumentReader.Identity identity;
        final String mimeType;
        Resolved(Path path, BoundedDocumentReader.Identity identity, String mimeType) {
            this.path = path;
            this.identity = identity;
            this.mimeType = mimeType;
        }
    }

    private record RecordResolution(Path root, LegacyIndexRecord record) { }

    static final class CollectionSource implements AutoCloseable {
        private final Path directory;
        private final BasicFileAttributes directoryIdentity;
        private final List<CollectionItem> items;
        private final long totalBytes;
        private final String mimeType;
        private boolean closed;

        CollectionSource(Path directory, BasicFileAttributes directoryIdentity,
                List<CollectionItem> items, long totalBytes, String mimeType) {
            this.directory = directory;
            this.directoryIdentity = directoryIdentity;
            this.items = items;
            this.totalBytes = totalBytes;
            this.mimeType = mimeType;
        }

        synchronized int itemCount() throws Failure { requireOpen(); return items.size(); }
        synchronized long totalBytes() throws Failure { requireOpen(); return totalBytes; }
        synchronized String mimeType() throws Failure { requireOpen(); return mimeType; }
        synchronized boolean imageCollection() throws Failure {
            requireOpen(); return mimeType.startsWith("image/");
        }
        synchronized List<CollectionItem> items() throws Failure {
            requireOpen(); return items;
        }
        synchronized void validateUnchanged() throws Failure {
            requireOpen();
            try {
                requireSame(directoryIdentity, attributes(directory));
                List<Path> paths = boundedChildren(directory);
                if (paths.size() != items.size()) throw new UnsafeIndexException();
                for (int index = 0; index < paths.size(); index++) {
                    CollectionItem item = items.get(index);
                    Path path = paths.get(index);
                    if (!path.equals(item.path) || Files.isSymbolicLink(path)) {
                        throw new UnsafeIndexException();
                    }
                    item.identity.requireSame(attributes(path));
                }
            } catch (IOException | SecurityException failure) {
                throw unsafe();
            }
        }
        private void requireOpen() throws Failure { if (closed) throw invalid(); }
        @Override public synchronized void close() { closed = true; }
    }

    static final class CollectionItem {
        private final Path path;
        private final BoundedDocumentReader.Identity identity;
        private final String displayName;
        private final String mimeType;

        CollectionItem(Path path, BoundedDocumentReader.Identity identity,
                String displayName, String mimeType) {
            this.path = path; this.identity = identity;
            this.displayName = displayName; this.mimeType = mimeType;
        }
        String displayName() { return displayName; }
        String mimeType() { return mimeType; }
        long sizeBytes() { return identity.size; }
        OwnedDocumentWriter.DocumentSource openSource() throws Failure {
            return new PinnedSource(path, identity, mimeType, ignored -> { });
        }
    }

    private static final class CollectionTooLargeException extends IOException { }

    /** Reads one file that must stay exactly the file it was when it was found. */
    private static final class PinnedSource implements OwnedDocumentWriter.DocumentSource {
        private final Path path;
        private final BoundedDocumentReader.Identity identity;
        private final String mimeType;
        private final SourceObserver observer;
        private final FileChannel channel;
        private boolean closed;

        PinnedSource(Path path, BoundedDocumentReader.Identity identity, String mimeType,
                SourceObserver observer) throws Failure {
            this.path = path;
            this.identity = identity;
            this.mimeType = mimeType;
            this.observer = observer;
            FileChannel opened = null;
            try {
                identity.requireSame(attributes(path));
                opened = FileChannel.open(path, StandardOpenOption.READ,
                        LinkOption.NOFOLLOW_LINKS);
                identity.requireSame(attributes(path));
                if (opened.size() != identity.size) throw new IOException("size");
                observer.checkpoint(SourceCheckpoint.OPEN);
                this.channel = opened;
            } catch (BoundedDocumentReader.UnsafeReadException failure) {
                closeQuietly(opened);
                throw unsafe();
            } catch (IOException | SecurityException failure) {
                closeQuietly(opened);
                throw unavailable();
            }
        }
        @Override public String mimeType() { return mimeType; }
        @Override public long sizeBytes() { return identity.size; }
        @Override public synchronized int read(long offset, byte[] target)
                throws OwnedDocumentWriter.Failure {
            if (closed || offset < 0 || offset > identity.size
                    || target == null || target.length < 1
                    || target.length > BoundedDocumentReader.MAXIMUM_CHUNK_BYTES) {
                throw new OwnedDocumentWriter.Failure("DOCUMENT_INVALID_ARGUMENT",
                        "The document request is invalid.");
            }
            try {
                identity.requireSame(attributes(path));
                int requested = (int) Math.min((long) target.length,
                        identity.size - offset);
                ByteBuffer buffer = ByteBuffer.wrap(target, 0, requested);
                int total = 0;
                int emptyReads = 0;
                while (buffer.hasRemaining()) {
                    int read = channel.read(buffer, offset + total);
                    if (read < 0) throw new BoundedDocumentReader.UnsafeReadException();
                    if (read == 0) {
                        if (++emptyReads > 8) {
                            throw new BoundedDocumentReader.UnsafeReadException();
                        }
                        continue;
                    }
                    emptyReads = 0;
                    total += read;
                }
                observer.checkpoint(SourceCheckpoint.READ);
                identity.requireSame(attributes(path));
                if (channel.size() != identity.size) {
                    throw new BoundedDocumentReader.UnsafeReadException();
                }
                return total;
            } catch (BoundedDocumentReader.UnsafeReadException failure) {
                throw new OwnedDocumentWriter.Failure("DOCUMENT_UNSAFE_STATE",
                        "The document state is unavailable.");
            } catch (IOException failure) {
                throw new OwnedDocumentWriter.Failure("DOCUMENT_UNAVAILABLE",
                        "The document is unavailable.");
            }
        }

        @Override public synchronized void close() {
            if (closed) return;
            closed = true;
            closeQuietly(channel);
            try { observer.checkpoint(SourceCheckpoint.CLOSE); }
            catch (IOException ignored) { }
        }
    }

    private static void closeQuietly(FileChannel channel) {
        if (channel == null) return;
        try { channel.close(); } catch (IOException ignored) { }
    }

    enum SourceCheckpoint { OPEN, READ, CLOSE }
    @FunctionalInterface interface SourceObserver {
        void checkpoint(SourceCheckpoint checkpoint) throws IOException;
    }

    private static final class UnsafeIndexException extends IOException { }
}
