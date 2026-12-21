package com.dhananjaytech.zenpdf_allpdftoolsinoneplace;

import java.util.Base64;

/** The pure rules of AndroidImageDecoderPlugin, kept apart so plain JUnit can check them. */
final class ImageConversionPolicy {
    /** The web client refuses larger photos first (androidImageDecoder.ts). */
    static final int MAXIMUM_INPUT_BYTES = 64 * 1024 * 1024;
    static final int MAXIMUM_CHUNK_BYTES = 524_288;
    /** The web asks for 12.6 MP at most; this leaves room without allowing a gigabyte bitmap. */
    static final long MAXIMUM_OUTPUT_PIXELS = 40_000_000L;
    private static final int MAXIMUM_ENCODED_CHUNK = (MAXIMUM_CHUNK_BYTES + 2) / 3 * 4;
    /**
     * The largest photo decoded at all: 16,384 x 16,384, the same line the web draws before it
     * decodes (MAX_OPENABLE_IMAGE_PIXELS). A 200 MP camera photo is under it; a header that claims
     * more is refused as too large before any pixel is allocated (20 Dec 2026 review).
     */
    static final long MAXIMUM_SOURCE_PIXELS = 16_384L * 16_384L;
    /** A session the page stopped using (its renderer died, say) is dropped after this long. */
    static final long IDLE_SESSION_MILLIS = 60_000L;

    private ImageConversionPolicy() { }

    /**
     * The decoded size for a pixel cap: the same rounded-down scale as planImageNormalization on
     * the web, so the page never scales the picture a second time.
     */
    static int[] targetSize(int width, int height, long maxPixels) {
        long pixels = (long) width * height;
        if (width < 1 || height < 1 || pixels <= maxPixels) return new int[] {width, height};
        double ratio = Math.sqrt((double) maxPixels / pixels);
        return new int[] {
                Math.max(1, (int) Math.floor(width * ratio)),
                Math.max(1, (int) Math.floor(height * ratio)),
        };
    }

    /** Whether a photo of this declared size is refused before decoding. */
    static boolean isTooLargeToDecode(int width, int height) {
        return width < 1 || height < 1 || (long) width * height > MAXIMUM_SOURCE_PIXELS;
    }

    /** Whether a session last used at {@code touchedAt} has been idle long enough to drop. */
    static boolean isIdle(long touchedAt, long now) {
        return now - touchedAt >= IDLE_SESSION_MILLIS;
    }

    /** One canonical base64 chunk of 1 byte to 512 KB, or null. */
    static byte[] decodeChunk(String value) {
        if (value == null || value.isEmpty() || value.length() > MAXIMUM_ENCODED_CHUNK) return null;
        try {
            byte[] bytes = Base64.getDecoder().decode(value);
            return bytes.length < 1 || bytes.length > MAXIMUM_CHUNK_BYTES
                    || !Base64.getEncoder().encodeToString(bytes).equals(value) ? null : bytes;
        } catch (IllegalArgumentException failure) {
            return null;
        }
    }

    /** A whole number in [minimum, maximum] from a bridge argument, or null. */
    static Long exactInteger(Object raw, long minimum, long maximum) {
        if (!(raw instanceof Number)) return null;
        double value = ((Number) raw).doubleValue();
        long integer = ((Number) raw).longValue();
        if (!Double.isFinite(value) || value != integer || integer < minimum || integer > maximum) return null;
        return integer;
    }
}
