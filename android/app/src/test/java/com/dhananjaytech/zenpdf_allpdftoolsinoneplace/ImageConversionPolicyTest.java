package com.dhananjaytech.zenpdf_allpdftoolsinoneplace;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Base64;
import org.junit.Test;

public final class ImageConversionPolicyTest {
    @Test public void photosWithinTheCapKeepTheirSize() {
        assertArrayEquals(new int[] {4080, 3072}, ImageConversionPolicy.targetSize(4080, 3072, 12_600_000));
        assertArrayEquals(new int[] {1, 1}, ImageConversionPolicy.targetSize(1, 1, 12_600_000));
    }

    @Test public void largerPhotosComeDownToTheCapWithTheWebRounding() {
        // A 50 MP Samsung photo, as planImageNormalization sizes it: floor(8160 * r) x floor(6120 * r).
        int[] size = ImageConversionPolicy.targetSize(8160, 6120, 12_600_000);
        double ratio = Math.sqrt(12_600_000d / (8160L * 6120));
        assertArrayEquals(new int[] {(int) Math.floor(8160 * ratio), (int) Math.floor(6120 * ratio)}, size);
        assertTrue((long) size[0] * size[1] <= 12_600_000);
        int[] low = ImageConversionPolicy.targetSize(12_000, 9_000, 7_000_000);
        assertTrue((long) low[0] * low[1] <= 7_000_000);
        assertEquals(12_000d / 9_000d, (double) low[0] / low[1], 0.01);
        // Like the web plan, a side never drops below 1 px.
        assertArrayEquals(new int[] {316, 1}, ImageConversionPolicy.targetSize(100_000, 1, 1));
    }

    @Test public void headersClaimingMoreThan268MegapixelsAreRefusedBeforeDecoding() {
        assertFalse(ImageConversionPolicy.isTooLargeToDecode(16_320, 12_240)); // a 200 MP camera photo
        assertFalse(ImageConversionPolicy.isTooLargeToDecode(16_384, 16_384));
        assertTrue(ImageConversionPolicy.isTooLargeToDecode(16_385, 16_384));
        assertTrue(ImageConversionPolicy.isTooLargeToDecode(Integer.MAX_VALUE, 2));
        assertTrue(ImageConversionPolicy.isTooLargeToDecode(0, 10));
    }

    @Test public void aSessionIsDroppedOnlyAfterAMinuteUnused() {
        assertFalse(ImageConversionPolicy.isIdle(1_000, 1_000 + ImageConversionPolicy.IDLE_SESSION_MILLIS - 1));
        assertTrue(ImageConversionPolicy.isIdle(1_000, 1_000 + ImageConversionPolicy.IDLE_SESSION_MILLIS));
    }

    @Test public void chunksMustBeCanonicalBase64OfAtMost512Kilobytes() {
        byte[] bytes = {1, 2, 3, 4, 5};
        assertArrayEquals(bytes, ImageConversionPolicy.decodeChunk(Base64.getEncoder().encodeToString(bytes)));
        byte[] largest = new byte[ImageConversionPolicy.MAXIMUM_CHUNK_BYTES];
        assertEquals(largest.length,
                ImageConversionPolicy.decodeChunk(Base64.getEncoder().encodeToString(largest)).length);
        assertNull(ImageConversionPolicy.decodeChunk(
                Base64.getEncoder().encodeToString(new byte[ImageConversionPolicy.MAXIMUM_CHUNK_BYTES + 1])));
        assertNull(ImageConversionPolicy.decodeChunk(null));
        assertNull(ImageConversionPolicy.decodeChunk(""));
        assertNull(ImageConversionPolicy.decodeChunk("AQID BA=="));
        assertNull(ImageConversionPolicy.decodeChunk("AQIDBA"));
        assertNull(ImageConversionPolicy.decodeChunk("AQIDBB=="));
    }

    @Test public void bridgeNumbersMustBeWholeAndInRange() {
        assertEquals(Long.valueOf(5), ImageConversionPolicy.exactInteger(5, 1, 10));
        assertEquals(Long.valueOf(5), ImageConversionPolicy.exactInteger(5.0d, 1, 10));
        assertNull(ImageConversionPolicy.exactInteger(5.5d, 1, 10));
        assertNull(ImageConversionPolicy.exactInteger(0, 1, 10));
        assertNull(ImageConversionPolicy.exactInteger(11L, 1, 10));
        assertNull(ImageConversionPolicy.exactInteger("5", 1, 10));
        assertNull(ImageConversionPolicy.exactInteger(Double.NaN, 1, 10));
    }
}
