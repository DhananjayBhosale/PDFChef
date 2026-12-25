package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import com.tom_roush.pdfbox.cos.COSArray;
import com.tom_roush.pdfbox.cos.COSDictionary;
import com.tom_roush.pdfbox.cos.COSName;
import com.tom_roush.pdfbox.pdmodel.PDDocument;
import com.tom_roush.pdfbox.pdmodel.PDPage;
import com.tom_roush.pdfbox.pdmodel.common.PDRectangle;
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitDestination;

import java.util.List;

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

    @Test(timeout = 20_000) public void aLinkToAPageWhoseParentsFormALoopIsLeftOut() throws Exception {
        try (PDDocument document = new PDDocument()) {
            PDPage page = new PDPage();
            PDPage second = new PDPage();
            document.addPage(page);
            document.addPage(second);
            PDPage looping = new PDPage();
            putInALoop(looping);
            page.setAnnotations(List.of(linkTo(looping, 10f), linkTo(second, 100f)));

            List<PdfReaderLinkIndex.Link> links = read(document);
            assertEquals(1, links.size());
            assertEquals(1, links.get(0).targetPage);
        }
    }

    @Test(timeout = 20_000) public void aPageWhoseOwnParentsFormALoopHasNoLinks() throws Exception {
        try (PDDocument document = new PDDocument()) {
            PDPage page = new PDPage(new COSDictionary());
            document.addPage(page);
            putInALoop(page);
            assertEquals(0, read(document).size());
        }
    }

    private static List<PdfReaderLinkIndex.Link> read(PDDocument document) {
        return PdfReaderLinkIndex.read(document, 0, () -> new PdfReaderOutline.Pages(document));
    }

    private static void putInALoop(PDPage page) {
        COSDictionary parent = new COSDictionary();
        COSDictionary grandparent = new COSDictionary();
        parent.setItem(COSName.TYPE, COSName.PAGES);
        grandparent.setItem(COSName.TYPE, COSName.PAGES);
        parent.setItem(COSName.PARENT, grandparent);
        grandparent.setItem(COSName.PARENT, parent);
        page.getCOSObject().setItem(COSName.PARENT, parent);
    }

    private static PDAnnotationLink linkTo(PDPage page, float bottom) {
        PDPageFitDestination destination = new PDPageFitDestination();
        destination.setPage(page);
        PDAnnotationLink link = new PDAnnotationLink();
        link.setRectangle(new PDRectangle(10f, bottom, 50f, 20f));
        link.setDestination(destination);
        return link;
    }
}
