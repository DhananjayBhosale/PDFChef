package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import android.annotation.SuppressLint;
import android.graphics.RectF;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.pdf.PdfDocument;
import androidx.pdf.PdfPoint;
import androidx.pdf.content.PdfPageGotoLinkContent;
import androidx.pdf.content.PdfPageLinkContent;
import androidx.pdf.view.PdfView;

import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import kotlin.coroutines.Continuation;
import kotlin.coroutines.CoroutineContext;
import kotlin.coroutines.EmptyCoroutineContext;
import kotlin.coroutines.intrinsics.IntrinsicsKt;

/**
 * The link, if any, under a tap on the page.
 *
 * The stock viewer follows links itself, but it centres an internal link's target on the
 * screen and does nothing for a target without a position (a "Fit" destination, common in
 * tables of contents). The reader asks the same document for the same links, so it can tell
 * a tap on a link from a tap meant to show or hide the bars, and can put an internal target
 * at the top of the screen.
 */
final class PdfReaderLinks {
    /** PdfView's internal ScrollAlignment.TOP. */
    private static final int ALIGN_TOP = 2;
    private static final ExecutorService LOOKUP = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "pdfchef-reader-links");
        thread.setDaemon(true);
        return thread;
    });

    /** A link under the tap. NaN coordinates mean the target names a page but no position. */
    static final class Hit {
        final boolean internal;
        final int page;
        final float x;
        final float y;

        Hit(boolean internal, int page, float x, float y) {
            this.internal = internal;
            this.page = page;
            this.x = x;
            this.y = y;
        }
    }

    interface Callback {
        /** Called once, on a background thread, with the link or null for none. */
        void onResult(@Nullable Hit hit);
    }

    private PdfReaderLinks() { }

    /**
     * The link under the point: first from the viewer's own link list, then, for an internal
     * link that list leaves out, from {@code fallback} (on the same background thread).
     */
    static void find(@NonNull PdfDocument document, @NonNull PdfPoint point,
            @Nullable PdfReaderLinkIndex fallback, @NonNull Callback callback) {
        AtomicBoolean answered = new AtomicBoolean();
        Callback once = hit -> {
            if (!answered.compareAndSet(false, true)) return;
            if (hit == null && fallback != null) {
                try {
                    PdfReaderLinkIndex.Link link = fallback.linkAt(point.getPageNum(), point.getX(), point.getY());
                    if (link != null) hit = new Hit(true, link.targetPage, Float.NaN, link.targetTop);
                } catch (RuntimeException | LinkageError unavailable) {
                    hit = null;
                }
            }
            callback.onResult(hit);
        };
        try {
            LOOKUP.execute(() -> {
                try {
                    Continuation<PdfDocument.PdfPageLinks> continuation = new Continuation<>() {
                        @NonNull
                        @Override
                        public CoroutineContext getContext() {
                            return EmptyCoroutineContext.INSTANCE;
                        }

                        @Override
                        public void resumeWith(@NonNull Object result) {
                            once.onResult(result instanceof PdfDocument.PdfPageLinks
                                    ? hitAt((PdfDocument.PdfPageLinks) result, point) : null);
                        }
                    };
                    Object result = document.getPageLinks(point.getPageNum(), continuation);
                    if (result != IntrinsicsKt.getCOROUTINE_SUSPENDED()) continuation.resumeWith(result);
                } catch (RuntimeException | LinkageError unavailable) {
                    once.onResult(null);
                }
            });
        } catch (RuntimeException rejected) {
            once.onResult(null);
        }
    }

    /** Closes the index after any lookup already queued, never under one. */
    static void closeLater(@NonNull PdfReaderLinkIndex index) {
        try {
            LOOKUP.execute(index::close);
        } catch (RuntimeException rejected) {
            index.close();
        }
    }

    @Nullable
    static Hit hitAt(@NonNull PdfDocument.PdfPageLinks links, @NonNull PdfPoint point) {
        for (PdfPageGotoLinkContent link : links.getGotoLinks()) {
            if (!contains(link.getBounds(), point)) continue;
            PdfPageGotoLinkContent.Destination target = link.getDestination();
            return new Hit(true, target.getPageNumber(),
                    position(target.getXCoordinate()), position(target.getYCoordinate()));
        }
        for (PdfPageLinkContent link : links.getExternalLinks()) {
            if (contains(link.getBounds(), point)) return new Hit(false, -1, Float.NaN, Float.NaN);
        }
        return null;
    }

    /** A usable coordinate, or NaN for "no position" (negative, infinite or missing). */
    static float position(float value) {
        return Float.isFinite(value) && value >= 0f ? value : Float.NaN;
    }

    private static boolean contains(@Nullable List<RectF> bounds, @NonNull PdfPoint point) {
        if (bounds == null) return false;
        for (RectF rect : bounds) {
            if (rect != null && rect.contains(point.getX(), point.getY())) return true;
        }
        return false;
    }

    /** Scroll so the point is at the top of the screen, not in its middle. */
    @SuppressLint("RestrictedApi")
    static void scrollToTop(@NonNull PdfView view, @NonNull PdfPoint point) {
        view.scrollToPosition$pdf_viewer(point, ALIGN_TOP);
    }
}
