package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.legacy;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.gson.JsonObject;
import java.lang.reflect.Method;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Set;
import java.util.SortedMap;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.concurrent.Callable;
import org.junit.Test;

public final class AndroidLegacyInspectorContractTest {
    @Test public void pluginSurfaceIsExactlyTwoPublicPromiseReads() throws Exception {
        Class<?> type = AndroidLegacyInspectorPlugin.class;
        CapacitorPlugin annotation = type.getAnnotation(CapacitorPlugin.class);
        assertNotNull(annotation);
        assertEquals("AndroidLegacyInspector", annotation.name());
        assertArrayEquals(new int[0], annotation.requestCodes());
        assertEquals(0, annotation.permissions().length);

        TreeSet<String> exposed = new TreeSet<>();
        for (Method method : type.getDeclaredMethods()) {
            PluginMethod pluginMethod = method.getAnnotation(PluginMethod.class);
            if (pluginMethod == null) continue;
            assertEquals(void.class, method.getReturnType());
            assertArrayEquals(new Class<?>[] {PluginCall.class}, method.getParameterTypes());
            assertEquals(PluginMethod.RETURN_PROMISE, pluginMethod.returnType());
            exposed.add(method.getName());
        }
        assertEquals(Set.of("readHistory", "readSettings"), exposed);
    }

}

/** Full-tree, no-follow preservation oracle shared by every behavioral read. */
final class LegacyInspectorTestSupport {
    static final class TreeEntry {
        final String type;
        final long size;
        final long modifiedMillis;
        final String sha256;
        final String symlinkTarget;
        TreeEntry(String type, long size, long modifiedMillis, String sha256, String symlinkTarget) {
            this.type = type; this.size = size; this.modifiedMillis = modifiedMillis;
            this.sha256 = sha256; this.symlinkTarget = symlinkTarget;
        }
        @Override public boolean equals(Object other) {
            if (!(other instanceof TreeEntry)) return false;
            TreeEntry that = (TreeEntry) other;
            return type.equals(that.type) && size == that.size && modifiedMillis == that.modifiedMillis
                    && sha256.equals(that.sha256) && symlinkTarget.equals(that.symlinkTarget);
        }
        @Override public int hashCode() {
            return java.util.Objects.hash(type, size, modifiedMillis, sha256, symlinkTarget);
        }
        @Override public String toString() {
            return type + "|" + size + "|" + modifiedMillis + "|" + sha256 + "|" + symlinkTarget;
        }
    }

    static JsonObject inspectTwiceUnchanged(Path fullSyntheticRoot, Callable<JsonObject> inspection)
            throws Exception {
        SortedMap<String, TreeEntry> before = snapshotTree(fullSyntheticRoot);
        JsonObject first = inspection.call();
        assertEquals("first read mutated the synthetic root", before, snapshotTree(fullSyntheticRoot));
        JsonObject second = inspection.call();
        assertEquals("two reads returned structurally different Gson trees", first, second);
        assertEquals("second read mutated the synthetic root", before, snapshotTree(fullSyntheticRoot));
        return first;
    }

    static void assertExactKeys(JsonObject value, String... keys) {
        assertEquals(new TreeSet<>(Arrays.asList(keys)), new TreeSet<>(value.keySet()));
    }

    static void assertHistory(JsonObject value, String health, int source, int invalid,
            int returned, boolean truncated) {
        assertExactKeys(value, "health", "sourceCount", "invalidRecordCount", "returnedCount",
                "truncated", "entries");
        assertEquals(health, value.get("health").getAsString());
        assertEquals(source, value.get("sourceCount").getAsInt());
        assertEquals(invalid, value.get("invalidRecordCount").getAsInt());
        assertEquals(returned, value.get("returnedCount").getAsInt());
        assertEquals(truncated, value.get("truncated").getAsBoolean());
        assertEquals(returned, value.getAsJsonArray("entries").size());
    }

    static void assertSettings(JsonObject value, String health, int invalid) {
        assertExactKeys(value, "health", "invalidValueCount", "values");
        assertEquals(health, value.get("health").getAsString());
        assertEquals(invalid, value.get("invalidValueCount").getAsInt());
        assertTrue(value.get("values").isJsonObject());
    }

    static SortedMap<String, TreeEntry> snapshotTree(Path root) throws Exception {
        SortedMap<String, TreeEntry> entries = new TreeMap<>();
        if (!Files.exists(root, LinkOption.NOFOLLOW_LINKS)) {
            entries.put("<absent-root>", new TreeEntry("ABSENT", 0, 0, "", ""));
            return entries;
        }
        Files.walkFileTree(root, new SimpleFileVisitor<Path>() {
            @Override public FileVisitResult preVisitDirectory(Path directory, BasicFileAttributes attrs)
                    throws java.io.IOException { add(directory); return FileVisitResult.CONTINUE; }
            @Override public FileVisitResult visitFile(Path file, BasicFileAttributes attrs)
                    throws java.io.IOException { add(file); return FileVisitResult.CONTINUE; }
            private void add(Path path) throws java.io.IOException {
                BasicFileAttributes attributes = Files.readAttributes(path, BasicFileAttributes.class,
                        LinkOption.NOFOLLOW_LINKS);
                String type = attributes.isRegularFile() ? "REGULAR_FILE"
                        : attributes.isDirectory() ? "DIRECTORY"
                        : attributes.isSymbolicLink() ? "SYMLINK" : "OTHER";
                String target = attributes.isSymbolicLink() ? Files.readSymbolicLink(path).toString() : "";
                String sha = attributes.isRegularFile() ? digest(Files.readAllBytes(path)) : "";
                String relative = root.relativize(path).normalize().toString().replace('\\', '/');
                if (relative.isEmpty()) relative = ".";
                entries.put(relative, new TreeEntry(type, attributes.size(),
                        attributes.lastModifiedTime().toMillis(), sha, target));
            }
        });
        return entries;
    }

    private static String digest(byte[] bytes) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(bytes);
            StringBuilder out = new StringBuilder();
            for (byte value : hash) out.append(String.format("%02x", value));
            return out.toString();
        } catch (Exception failure) { throw new AssertionError(failure); }
    }
}
