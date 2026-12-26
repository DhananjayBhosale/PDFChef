package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.legacy;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Map;

/** Read-only parser for the legacy index. It never delegates to the mutating legacy repository. */
public final class LegacyHistoryInspector {
    static final long DEFAULT_MAX_BYTES = LegacyIndexRecord.MAXIMUM_INDEX_BYTES;
    static final int DEFAULT_MAX_SOURCE = LegacyIndexRecord.MAXIMUM_RECORDS;
    static final int DEFAULT_MAX_JSON_NESTING = LegacyIndexRecord.MAXIMUM_JSON_NESTING;
    static final int DEFAULT_MAX_FILESYSTEM_DEPTH = 32;
    static final int DEFAULT_MAX_FILESYSTEM_NODES = 10_000;
    private static final int MAX_RETURNED = 300;

    private final File filesDir;
    private final long maxBytes;
    private final int maxSource;
    private final int maxJsonNesting;
    private final int maxFilesystemDepth;
    private final int maxFilesystemNodes;

    public LegacyHistoryInspector(File filesDir) {
        this(filesDir, DEFAULT_MAX_BYTES, DEFAULT_MAX_SOURCE, DEFAULT_MAX_JSON_NESTING,
                DEFAULT_MAX_FILESYSTEM_DEPTH, DEFAULT_MAX_FILESYSTEM_NODES);
    }

    LegacyHistoryInspector(File filesDir, long maxBytes, int maxSource, int maxJsonNesting,
            int maxFilesystemDepth, int maxFilesystemNodes) {
        this.filesDir = filesDir;
        this.maxBytes = maxBytes;
        this.maxSource = maxSource;
        this.maxJsonNesting = maxJsonNesting;
        this.maxFilesystemDepth = maxFilesystemDepth;
        this.maxFilesystemNodes = maxFilesystemNodes;
    }

    static JsonObject corruptSnapshot() { return emptySnapshot("corrupt"); }

    public JsonObject read() {
        File index = new File(filesDir, "processed_index.json");
        if (isSymlink(index)) return corruptSnapshot();
        if (!index.exists()) return emptySnapshot("missing");
        if (!index.isFile()) return corruptSnapshot();
        final String raw;
        try {
            raw = LegacyIndexRecord.decodeUtf8(readBounded(index, maxBytes));
        } catch (IOException failure) {
            return corruptSnapshot();
        }
        if (raw.isBlank()) return emptySnapshot("blank");

        try (JsonReader reader = LegacyIndexRecord.strictReader(raw, maxJsonNesting)) {
            if (reader.peek() != JsonToken.BEGIN_ARRAY) return corruptSnapshot();
            ArrayList<Record> records = new ArrayList<>();
            Map<Long, Integer> idFrequency = new HashMap<>();
            int sourceCount = 0;
            int invalidCount = 0;
            reader.beginArray();
            while (reader.hasNext()) {
                sourceCount++;
                if (sourceCount > maxSource) return corruptSnapshot();
                Record record = new Record(sourceCount);
                record.readFrom(reader);
                records.add(record);
                if (record.id != null) idFrequency.merge(record.id, 1, Integer::sum);
            }
            reader.endArray();
            if (reader.peek() != JsonToken.END_DOCUMENT) return corruptSnapshot();

            ArrayList<Record> valid = new ArrayList<>();
            int[] globalNodes = {0};
            for (Record record : records) {
                if (!record.schemaValid || record.id == null
                        || idFrequency.get(record.id) > 1) {
                    invalidCount++;
                    continue;
                }
                try {
                    record.validateOutput(filesDir, maxFilesystemDepth, maxFilesystemNodes,
                            globalNodes);
                    valid.add(record);
                } catch (IOException invalidRecord) {
                    invalidCount++;
                }
            }
            valid.sort(Comparator.comparingLong((Record record) -> record.createdAt)
                    .reversed().thenComparingInt(record -> record.sourceOrder));
            JsonArray entries = new JsonArray();
            for (int indexAt = 0; indexAt < Math.min(MAX_RETURNED, valid.size()); indexAt++) {
                entries.add(valid.get(indexAt).toSnapshot());
            }
            JsonObject snapshot = new JsonObject();
            snapshot.addProperty("health", invalidCount == 0 ? "ok" : "partial_invalid");
            snapshot.addProperty("sourceCount", sourceCount);
            snapshot.addProperty("invalidRecordCount", invalidCount);
            snapshot.addProperty("returnedCount", entries.size());
            snapshot.addProperty("truncated", valid.size() > MAX_RETURNED);
            snapshot.add("entries", entries);
            return snapshot;
        } catch (IOException syntaxOrNestingFailure) {
            return corruptSnapshot();
        }
    }

    private static JsonObject emptySnapshot(String health) {
        JsonObject result = new JsonObject();
        result.addProperty("health", health);
        result.addProperty("sourceCount", 0);
        result.addProperty("invalidRecordCount", 0);
        result.addProperty("returnedCount", 0);
        result.addProperty("truncated", false);
        result.add("entries", new JsonArray());
        return result;
    }

    private static byte[] readBounded(File source, long limit) throws IOException {
        try (FileInputStream input = new FileInputStream(source);
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            long count = 0;
            for (int read; (read = input.read(buffer)) != -1;) {
                count += read;
                if (count > limit) throw new IOException("limit");
                output.write(buffer, 0, read);
            }
            return output.toByteArray();
        }
    }

    private static boolean isSymlink(File file) {
        try { return Files.isSymbolicLink(file.toPath()); }
        catch (Exception ignored) { return true; }
    }

    private static final class Record extends LegacyIndexRecord {
        final int sourceOrder;
        boolean available;
        int resolvedItemCount;

        Record(int sourceOrder) { this.sourceOrder = sourceOrder; }

        void validateOutput(File filesDir, int maxDepth, int maxNodes, int[] globalNodes)
                throws IOException {
            File root = new File(filesDir, "processed");
            File output = new File(root, storedFileName);
            if (isSymlink(root)
                    || !output.getCanonicalFile().getParentFile().equals(root.getCanonicalFile())
                    || isSymlink(output)) throw new IOException("unsafe");
            if (!output.exists()) {
                available = false;
                if (collection) resolvedItemCount = itemCount != null ? itemCount : 1;
                return;
            }
            // Early PDF Chef indexes predate the explicit isDirectory field.
            // Infer only from this exact no-follow managed child; never reject
            // an otherwise valid older file merely because the newer metadata
            // key did not exist when it was created.
            if (!hasCollection) {
                collection = Files.isDirectory(output.toPath(), LinkOption.NOFOLLOW_LINKS);
            }
            boolean correctType = collection
                    ? Files.isDirectory(output.toPath(), LinkOption.NOFOLLOW_LINKS)
                    : Files.isRegularFile(output.toPath(), LinkOption.NOFOLLOW_LINKS);
            if (!correctType || !Files.isReadable(output.toPath())) throw new IOException("wrong type");
            available = true;
            if (collection) {
                resolvedItemCount = itemCount != null ? itemCount
                        : countFiles(output, 0, maxDepth, maxNodes, globalNodes);
            }
        }

        JsonObject toSnapshot() {
            JsonObject result = new JsonObject();
            result.addProperty("kind", collection ? "collection" : "file");
            result.addProperty("ref", "a1_" + id);
            result.addProperty("displayName", displayName);
            result.addProperty("toolId", toolName);
            result.addProperty("createdAt", createdAt);
            result.addProperty("available", available);
            if (collection) result.addProperty("itemCount", resolvedItemCount);
            else {
                result.add("mimeType", mimeType != null ? new JsonPrimitive(mimeType) : JsonNull.INSTANCE);
                result.addProperty("sizeBytes", sizeBytes);
            }
            return result;
        }
    }

    private static int countFiles(File item, int depth, int maxDepth, int maxNodes,
            int[] globalNodes) throws IOException {
        if (depth > maxDepth || ++globalNodes[0] > maxNodes || isSymlink(item)) {
            throw new IOException("bound");
        }
        if (item.isFile()) return 1;
        File[] children = item.listFiles();
        if (children == null) throw new IOException("unreadable");
        int count = 0;
        for (File child : children) count += countFiles(child, depth + 1, maxDepth, maxNodes, globalNodes);
        return Math.max(1, count);
    }
}
