package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import com.tom_roush.pdfbox.pdmodel.common.PDRectangle;

import org.junit.Test;

public final class PdfReaderLinksTest {
    @Test public void aTargetWithoutAPositionMeansTheTopOfThePage() {
        assertTrue(Float.isNaN(PdfReaderLinks.position(Float.NaN)));
        assertTrue(Float.isNaN(PdfReaderLinks.position(-1f)));
        assertTrue(Float.isNaN(PdfReaderLinks.position(Float.POSITIVE_INFINITY)));
        assertEquals(0f, PdfReaderLinks.position(0f), 0f);
        assertEquals(120.5f, PdfReaderLinks.position(120.5f), 0f);
    }

    @Test public void linkRectanglesAreMeasuredFromTheCropBoxTopLeft() {
        // A4 media box with a crop box inset by 10 pt on the left and 20 pt at the bottom.
        PDRectangle crop = new PDRectangle(10f, 20f, 585f, 822f);
        // A link from (55, 54) to (200, 76) in PDF space.
        float[] box = PdfReaderLinkIndex.toTopLeft(crop, 200f, 76f, 55f, 54f);
        assertArrayEquals(new float[] {45f, 842f - 76f, 190f, 842f - 54f}, box, 0.001f);
    }
}
