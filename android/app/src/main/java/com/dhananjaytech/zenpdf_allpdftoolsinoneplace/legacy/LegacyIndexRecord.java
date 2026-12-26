package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.legacy;

import com.google.gson.Strictness;
import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;
import java.io.IOException;
import java.io.StringReader;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * One entry of the old app's file list, processed_index.json. Recent lists these entries and the
 * documents plugin opens them, so both read them here: a file that is listed also opens.
 */
public class LegacyIndexRecord {
    public static final long MAXIMUM_INDEX_BYTES = 4L * 1024L * 1024L;
    public static final int MAXIMUM_RECORDS = 10_000;
    public static final int MAXIMUM_JSON_NESTING = 64;
    public static final long MAXIMUM_SAFE_INTEGER = 9_007_199_254_740_991L;
    private static final Pattern ADDRESS = Pattern.compile("(?:\u0000|[\\\\/]|^[A-Za-z][A-Za-z0-9+.-]*:|\\.\\.)");

    public boolean schemaValid = true;
    public Long id, sizeBytes, createdAt;
    public String displayName, toolName, storedFileName, mimeType;
    /** False with {@link #hasCollection} false means "not written down": look at the file itself. */
    public boolean collection, hasCollection;
    public Integer itemCount;

    public static JsonReader strictReader(String raw, int maxNesting) {
        JsonReader reader = new JsonReader(new StringReader(raw));
        reader.setStrictness(Strictness.STRICT);
        reader.setNestingLimit(maxNesting);
        return reader;
    }

    public static String decodeUtf8(byte[] input) throws IOException {
        try {
            return StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(input)).toString();
        } catch (CharacterCodingException failure) {
            throw new IOException("utf8", failure);
        }
    }

    public static boolean isBasename(String name) {
        return !name.isEmpty() && !name.equals(".") && !name.equals("..")
                && name.indexOf('/') < 0 && name.indexOf('\\') < 0;
    }

    /** Always consumes one complete array member. A wrong field makes only this record invalid. */
    public final void readFrom(JsonReader reader) throws IOException {
        if (reader.peek() != JsonToken.BEGIN_OBJECT) {
            reader.skipValue();
            schemaValid = false;
            return;
        }
        Set<String> seen = new HashSet<>();
        reader.beginObject();
        while (reader.hasNext()) {
            String name = reader.nextName();
            if (!seen.add(name)) {
                schemaValid = false;
                reader.skipValue();
                continue;
            }
            try {
                switch (name) {
                    case "id": id = positiveLong(reader); break;
                    case "displayName": displayName = requiredString(reader); break;
                    case "toolName": toolName = requiredString(reader); break;
                    case "sizeBytes": sizeBytes = nonNegativeLong(reader); break;
                    case "createdAtMillis": createdAt = nonNegativeLong(reader); break;
                    case "storedFileName": storedFileName = requiredString(reader); break;
                    case "mimeType": mimeType = requiredString(reader); break;
                    case "isDirectory": collection = requiredBoolean(reader); hasCollection = true; break;
                    case "itemCount": itemCount = positiveInt(reader); break;
                    default: schemaValid = false; reader.skipValue();
                }
            } catch (IOException invalidField) {
                schemaValid = false;
            }
        }
        reader.endObject();
        // Size, type and count are only what the old app wrote down; the file on disk is what opens.
        if (id == null || displayName == null || toolName == null || sizeBytes == null
                || createdAt == null || storedFileName == null
                || displayName.isBlank()
                || ADDRESS.matcher(displayName).find()
                || ADDRESS.matcher(toolName).find()
                || !isBasename(storedFileName)) {
            schemaValid = false;
        }
    }

    private static long positiveLong(JsonReader reader) throws IOException {
        long value = nonNegativeLong(reader);
        if (value < 1) throw new IOException("invalid");
        return value;
    }

    private static long nonNegativeLong(JsonReader reader) throws IOException {
        if (reader.peek() != JsonToken.NUMBER) {
            reader.skipValue();
            throw new IOException("invalid");
        }
        String text = reader.nextString();
        if (!text.matches("0|[1-9][0-9]*")) throw new IOException("invalid");
        try {
            long value = Long.parseLong(text);
            if (value > MAXIMUM_SAFE_INTEGER) throw new IOException("invalid");
            return value;
        } catch (NumberFormatException failure) {
            throw new IOException("invalid", failure);
        }
    }

    private static int positiveInt(JsonReader reader) throws IOException {
        long value = positiveLong(reader);
        if (value > Integer.MAX_VALUE) throw new IOException("invalid");
        return (int) value;
    }

    private static String requiredString(JsonReader reader) throws IOException {
        if (reader.peek() != JsonToken.STRING) {
            reader.skipValue();
            throw new IOException("invalid");
        }
        String value = reader.nextString();
        if (value.indexOf('\0') >= 0) throw new IOException("invalid");
        return value;
    }

    private static boolean requiredBoolean(JsonReader reader) throws IOException {
        if (reader.peek() != JsonToken.BOOLEAN) {
            reader.skipValue();
            throw new IOException("invalid");
        }
        return reader.nextBoolean();
    }
}
