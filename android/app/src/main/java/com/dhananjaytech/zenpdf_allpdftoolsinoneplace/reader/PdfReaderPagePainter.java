package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.RectF;
import android.net.Uri;
import android.util.Size;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.pdf.PdfDocument;
import androidx.pdf.PdfPoint;
import androidx.pdf.content.PdfPageLinkContent;
import androidx.pdf.content.PdfPageTextContent;

import java.io.IOException;

import kotlin.coroutines.Continuation;
import kotlin.coroutines.CoroutineContext;
import kotlin.coroutines.EmptyCoroutineContext;
import kotlin.coroutines.intrinsics.IntrinsicsKt;

/**
 * Asks the document the viewer has open for what "Page by page" shows, so a protected file needs
 * no second password and turned or cropped pages look as they do in the scroll. Every call waits
 * for its answer: background thread only.
 */
final class PdfReaderPagePainter implements PdfReaderPagePictures.Painter<Bitmap> {
    /** US Letter, for a page that does not even tell its size. */
    private static final int UNKNOWN_WIDTH = 612;
    private static final int UNKNOWN_HEIGHT = 792;

    /** One of the document's suspend functions. */
    private interface Call<T> {
        Object start(@NonNull Continuation<? super T> then);
    }

    private final PdfDocument document;

    PdfReaderPagePainter(@NonNull PdfDocument document) {
        this.document = document;
    }

    @Nullable
    @Override
    public PdfReaderPagePictures.Picture<Bitmap> paint(int page, @NonNull PdfReaderPagePictures.Room room) {
        int width = UNKNOWN_WIDTH;
        int height = UNKNOWN_HEIGHT;
        Bitmap image;
        try {
            PdfDocument.PageInfo info = await(then -> document.getPageInfo(page, then), PdfDocument.PageInfo.class);
            width = info.getWidth();
            height = info.getHeight();
            int[] size = PdfReaderPaperMath.fit(width, height, room.width, room.height);
            image = draw(page, new Size(size[0], size[1]), null);
        } catch (InterruptedException stopped) {
            return null;
        } catch (Exception | LinkageError | OutOfMemoryError unreadable) {
            // Blank paper, as the scroll shows for a page it cannot draw.
            image = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
            image.eraseColor(Color.WHITE);
        }
        return new PdfReaderPagePictures.Picture<>(page, room, image, width, height);
    }

    @Override
    public void discard(@NonNull Bitmap image) { image.recycle(); }

    /** The part {@code region} of a page drawn as large as {@code whole}, or null. */
    @Nullable
    Bitmap paint(int page, @NonNull Size whole, @NonNull Rect region) {
        try {
            return draw(page, whole, region);
        } catch (Exception | LinkageError | OutOfMemoryError unreadable) {
            return null;
        }
    }

    private Bitmap draw(int page, @NonNull Size whole, @Nullable Rect region) throws Exception {
        try (PdfDocument.BitmapSource source = document.getPageBitmapSource(page)) {
            return await(then -> source.getBitmap(whole, region, then), Bitmap.class);
        }
    }

    /** Where the web link at this point leads, or null. */
    @Nullable
    Uri webLinkAt(@NonNull PdfPoint point) {
        try {
            PdfDocument.PdfPageLinks links = await(
                    then -> document.getPageLinks(point.getPageNum(), then), PdfDocument.PdfPageLinks.class);
            for (PdfPageLinkContent link : links.getExternalLinks()) {
                for (RectF area : link.getBounds()) {
                    if (area.contains(point.getX(), point.getY())) return link.getUri();
                }
            }
        } catch (Exception | LinkageError unavailable) {
            // The link stays where it is; there is nothing to open.
        }
        return null;
    }

    /** The page's text for a screen reader, or null where the phone cannot read it. */
    @Nullable
    String textOf(int page) {
        try {
            PdfDocument.PdfPageContent content = await(
                    then -> document.getPageContent(page, then), PdfDocument.PdfPageContent.class);
            StringBuilder text = new StringBuilder();
            for (PdfPageTextContent part : content.getTextContents()) text.append(part.getText()).append('\n');
            return text.toString().strip();
        } catch (Exception | LinkageError | OutOfMemoryError unavailable) {
            return null;
        }
    }

    private static <T> T await(@NonNull Call<T> call, @NonNull Class<T> type) throws Exception {
        Answer<T> answer = new Answer<>();
        Object result = call.start(answer);
        if (result == IntrinsicsKt.getCOROUTINE_SUSPENDED()) result = answer.take();
        // A failure arrives as an object of its own kind.
        if (!type.isInstance(result)) throw new IOException("the document gave no answer");
        return type.cast(result);
    }

    private static final class Answer<T> implements Continuation<T> {
        private Object result;
        private boolean here;
        private boolean left;

        @NonNull
        @Override
        public CoroutineContext getContext() { return EmptyCoroutineContext.INSTANCE; }

        @Override
        public synchronized void resumeWith(@NonNull Object result) {
            if (left) {
                if (result instanceof Bitmap) ((Bitmap) result).recycle();
                return;
            }
            this.result = result;
            here = true;
            notifyAll();
        }

        synchronized Object take() throws InterruptedException {
            try {
                while (!here) wait();
                return result;
            } catch (InterruptedException stopped) {
                left = true;
                throw stopped;
            }
        }
    }
}
