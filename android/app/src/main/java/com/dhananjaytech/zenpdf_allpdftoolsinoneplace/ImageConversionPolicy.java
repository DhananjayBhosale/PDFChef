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
