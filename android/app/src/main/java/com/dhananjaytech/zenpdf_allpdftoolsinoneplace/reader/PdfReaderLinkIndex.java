package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.tom_roush.pdfbox.android.PDFBoxResourceLoader;
import com.tom_roush.pdfbox.pdmodel.PDDocument;
import com.tom_roush.pdfbox.pdmodel.PDPage;
import com.tom_roush.pdfbox.pdmodel.common.PDRectangle;
import com.tom_roush.pdfbox.pdmodel.interactive.action.PDAction;
import com.tom_roush.pdfbox.pdmodel.interactive.action.PDActionGoTo;
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotation;
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDDestination;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDNamedDestination;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageDestination;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitHeightDestination;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitWidthDestination;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageXYZDestination;

import java.io.Closeable;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.function.Supplier;

/**
 * Internal links the stock viewer does not report.
 *
 * The viewer's link list leaves out a link whose target names a page without a position, the
 * "Fit" kind that many tables of contents and "Back to contents" buttons use, so tapping one did
 * nothing. This reads the same document's link annotations with PDFBox, page by page and only
 * when a tap found no link, and answers with the target page and, when there is one, its top.
 *
 * Coordinates are page points from the top-left corner of the page's crop box, as the viewer
 * uses. Pages turned with /Rotate are not mapped and report no links.
 */
final class PdfReaderLinkIndex implements Closeable {
    /** A link rectangle on one page and where it goes. */
    static final class Link {
        final float left;
        final float top;
        final float right;
        final float bottom;
        final int targetPage;
        /** The target's top in page points from the top, or NaN for the top of the page. */
        final float targetTop;

        Link(float left, float top, float right, float bottom, int targetPage, float targetTop) {
            this.left = left;
            this.top = top;
            this.right = right;
            this.bottom = bottom;
            this.targetPage = targetPage;
            this.targetTop = targetTop;
        }

        boolean contains(float x, float y) {
            return x >= left && x <= right && y >= top && y <= bottom;
        }
    }

    private final Context context;
    private final Path snapshot;
    @Nullable private final char[] password;
    @Nullable private PDDocument document;
    private boolean unavailable;
    @Nullable private List<Link>[] pages;
    @Nullable private PdfReaderOutline.Pages numbers;

    PdfReaderLinkIndex(@NonNull Context context, @NonNull Path snapshot, @Nullable char[] password) {
        this.context = context.getApplicationContext();
        this.snapshot = snapshot;
        this.password = password == null ? null : password.clone();
    }

    /** The internal link under the point, or null. Blocking: call off the main thread. */
    @Nullable
    synchronized Link linkAt(int page, float x, float y) {
        List<Link> links = linksOn(page);
        if (links == null) return null;
        for (Link link : links) {
            if (link.contains(x, y)) return link;
        }
        return null;
    }

    @Nullable
    @SuppressWarnings("unchecked")
    private List<Link> linksOn(int page) {
        PDDocument opened = open();
        if (opened == null || page < 0 || page >= opened.getNumberOfPages()) return null;
        if (pages == null) pages = new List[opened.getNumberOfPages()];
        if (pages[page] == null) pages[page] = read(opened, page, this::numbers);
        return pages[page];
    }

    @Nullable
    private PDDocument open() {
        if (document != null || unavailable) return document;
        try {
            PDFBoxResourceLoader.init(context);
            document = PDDocument.load(snapshot.toFile(),
                    password == null ? "" : new String(password),
                    PdfReaderSearchEngine.searchMemory());
        } catch (Exception | LinkageError | OutOfMemoryError failure) {
            unavailable = true;
        }
        return document;
    }

    /** Read once for the document, and only when a link needs it. */
    private PdfReaderOutline.Pages numbers() {
        if (numbers == null) numbers = new PdfReaderOutline.Pages(document);
        return numbers;
    }

    static List<Link> read(@NonNull PDDocument document, int pageIndex,
            @NonNull Supplier<PdfReaderOutline.Pages> numbers) {
        ArrayList<Link> links = new ArrayList<>();
        try {
            PDPage page = document.getPage(pageIndex);
            if (page.getRotation() % 360 != 0) return links;
            PDRectangle crop = page.getCropBox();
            for (PDAnnotation annotation : page.getAnnotations()) {
                if (!(annotation instanceof PDAnnotationLink)) continue;
                PDAnnotationLink link = (PDAnnotationLink) annotation;
                PDRectangle rect = link.getRectangle();
                if (rect == null) continue;
                PDDestination destination = link.getDestination();
                if (destination == null) {
                    PDAction action = link.getAction();
                    if (action instanceof PDActionGoTo) destination = ((PDActionGoTo) action).getDestination();
                }
                if (destination instanceof PDNamedDestination) {
                    destination = document.getDocumentCatalog()
                            .findNamedDestinationPage((PDNamedDestination) destination);
                }
                if (!(destination instanceof PDPageDestination)) continue;
                PDPageDestination target = (PDPageDestination) destination;
                int targetPage = numbers.get().numberOf(target) - 1;
                if (targetPage < 0 || targetPage >= document.getNumberOfPages()) continue;
                float targetTop = targetTop(document.getPage(targetPage), target);
                float[] box = toTopLeft(crop, rect.getLowerLeftX(), rect.getLowerLeftY(),
                        rect.getUpperRightX(), rect.getUpperRightY());
                links.add(new Link(box[0], box[1], box[2], box[3], targetPage, targetTop));
            }
        } catch (Exception | LinkageError | StackOverflowError | OutOfMemoryError unreadable) {
            // A page whose links cannot be read simply has none.
        }
        return links;
    }

    /** A rectangle in PDF space (origin bottom-left) as left, top, right, bottom from the crop box's top-left. */
    static float[] toTopLeft(@NonNull PDRectangle crop, float x1, float y1, float x2, float y2) {
        float left = Math.min(x1, x2) - crop.getLowerLeftX();
        float right = Math.max(x1, x2) - crop.getLowerLeftX();
        float top = crop.getUpperRightY() - Math.max(y1, y2);
        float bottom = crop.getUpperRightY() - Math.min(y1, y2);
        return new float[] {left, top, right, bottom};
    }

    private static float targetTop(@NonNull PDPage page, @NonNull PDPageDestination target) {
        int top = -1;
        if (target instanceof PDPageXYZDestination) top = ((PDPageXYZDestination) target).getTop();
        else if (target instanceof PDPageFitWidthDestination) top = ((PDPageFitWidthDestination) target).getTop();
        if (top < 0 || target instanceof PDPageFitHeightDestination) return Float.NaN;
        PDRectangle crop = page.getCropBox();
        float fromTop = crop.getUpperRightY() - top;
        return fromTop >= 0 && fromTop <= crop.getHeight() ? fromTop : Float.NaN;
    }

    @Override
    public synchronized void close() {
        if (password != null) Arrays.fill(password, '\0');
        if (document != null) {
            try { document.close(); }
            catch (Exception ignored) { }
            document = null;
            numbers = null;
        }
        unavailable = true;
    }
}
