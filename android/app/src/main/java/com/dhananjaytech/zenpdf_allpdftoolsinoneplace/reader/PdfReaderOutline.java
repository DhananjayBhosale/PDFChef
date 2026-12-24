package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.tom_roush.pdfbox.android.PDFBoxResourceLoader;
import com.tom_roush.pdfbox.cos.COSDictionary;
import com.tom_roush.pdfbox.pdmodel.PDDocument;
import com.tom_roush.pdfbox.pdmodel.PDPage;
import com.tom_roush.pdfbox.pdmodel.encryption.InvalidPasswordException;
import com.tom_roush.pdfbox.pdmodel.interactive.action.PDAction;
import com.tom_roush.pdfbox.pdmodel.interactive.action.PDActionGoTo;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDDestination;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDNamedDestination;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageDestination;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.outline.PDDocumentOutline;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.outline.PDOutlineItem;

import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;

/**
 * Reads a PDF's bookmarks with PDFBox, because the stock viewer has no call for them.
 *
 * It has its own low-priority thread, one document at a time, so it never holds up search, tools
 * or drawing. A file whose bookmarks cannot be read simply has none. PDFBox's working copy stays
 * in memory, never on disk, as for search.
 */
final class PdfReaderOutline {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final ExecutorService READER = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "pdfchef-reader-outline");
        thread.setDaemon(true);
        thread.setPriority(Thread.MIN_PRIORITY);
        return thread;
    });

    /** What was found. Holds no PDFBox object, so the document's memory is free again. */
    static final class Result {
        final List<PdfReaderBookmarks.Bookmark> bookmarks;
        /** The file is encrypted, also when it opens without a password. */
        final boolean encrypted;

        Result(@NonNull List<PdfReaderBookmarks.Bookmark> bookmarks, boolean encrypted) {
            this.bookmarks = Collections.unmodifiableList(bookmarks);
            this.encrypted = encrypted;
        }
    }

    interface Callback {
        /** Called at most once, on the main thread, and never after {@link Request#cancel}. */
        void onResult(@NonNull Result result);
    }

    /**
     * One read. The callback, which leads to the Activity, is held only here and is dropped on
     * cancel: PDFBox cannot be stopped in the middle of loading a file.
     */
    static final class Request {
        @Nullable private volatile Callback callback;
        @Nullable private final char[] password;
        @Nullable private Future<?> task;

        private Request(@NonNull Callback callback, @Nullable char[] password) {
            this.callback = callback;
            this.password = password;
        }

        void cancel() {
            callback = null;
            if (task != null) task.cancel(true);
            // A read that is still waiting never runs, so it cannot clear the password itself.
            clearPassword();
        }

        private void clearPassword() {
            if (password != null) Arrays.fill(password, '\0');
        }

        private boolean isWanted() {
            return callback != null;
        }

        private void deliver(@NonNull Result result) {
            Callback receiver = callback;
            callback = null;
            if (receiver != null) receiver.onResult(result);
        }
    }

    private PdfReaderOutline() { }

    /** Call on the main thread. {@code password} is cleared after use or on cancel: pass a copy. */
    @NonNull
    static Request read(@NonNull Context context, @NonNull Path snapshot, long sizeBytes,
            @Nullable char[] password, int pageCount, @NonNull Callback callback) {
        Context application = context.getApplicationContext();
        Request request = new Request(callback, password);
        try {
            request.task = READER.submit(() -> {
                Result result = load(application, snapshot, sizeBytes, pageCount, request);
                MAIN.post(() -> request.deliver(result));
            });
        } catch (RejectedExecutionException unavailable) {
            request.clearPassword();
        }
        return request;
    }

    private static long freeHeapBytes() {
        Runtime runtime = Runtime.getRuntime();
        return runtime.maxMemory() - (runtime.totalMemory() - runtime.freeMemory());
    }

    @NonNull
    private static Result load(Context context, Path snapshot, long sizeBytes, int pageCount,
            Request request) {
        char[] password = request.password;
        ArrayList<PdfReaderBookmarks.Bookmark> bookmarks = new ArrayList<>();
        boolean encrypted = password != null;
        try {
            if (request.isWanted() && PdfReaderBookmarks.fits(sizeBytes, freeHeapBytes())) {
                PDFBoxResourceLoader.init(context);
                try (PDDocument document = PDDocument.load(snapshot.toFile(),
                        password == null ? "" : new String(password),
                        PdfReaderSearchEngine.searchMemory())) {
                    encrypted = document.isEncrypted();
                    PDDocumentOutline outline = document.getDocumentCatalog().getDocumentOutline();
                    PDOutlineItem first = outline == null ? null : outline.getFirstChild();
                    if (first != null) {
                        PdfReaderBookmarks.flatten(new Item(first, new Pages(document)), pageCount,
                                request::isWanted, bookmarks);
                    }
                }
            }
        } catch (InvalidPasswordException locked) {
            encrypted = true;
        } catch (Exception | LinkageError | StackOverflowError | OutOfMemoryError unreadable) {
            // The bookmarks read so far still lead to their pages.
        } finally {
            request.clearPassword();
        }
        return new Result(bookmarks, encrypted);
    }

    /** One outline entry of the open PDFBox document. */
    private static final class Item implements PdfReaderBookmarks.Entry {
        private final PDOutlineItem item;
        private final Pages pages;

        Item(PDOutlineItem item, Pages pages) {
            this.item = item;
            this.pages = pages;
        }

        @NonNull
        @Override public Object identity() {
            return item.getCOSObject();
        }

        @Nullable
        @Override public String title() {
            return item.getTitle();
        }

        @Override public int page() throws IOException {
            PDDestination destination = item.getDestination();
            if (destination == null) {
                // A link to a website or to another file is another kind of action, and is left out.
                PDAction action = item.getAction();
                if (action instanceof PDActionGoTo) destination = ((PDActionGoTo) action).getDestination();
            }
            return pages.numberOf(destination);
        }

        @Nullable
        @Override public PdfReaderBookmarks.Entry firstChild() {
            return wrap(item.getFirstChild());
        }

        @Nullable
        @Override public PdfReaderBookmarks.Entry nextSibling() {
            return wrap(item.getNextSibling());
        }

        @Nullable
        private Item wrap(@Nullable PDOutlineItem other) {
            return other == null ? null : new Item(other, pages);
        }
    }

    /**
     * Page numbers of destinations. The page tree is read once: PDFBox's own
     * retrievePageNumber() walks it again for every bookmark, and never ends on a page whose
     * parents form a loop.
     */
    private static final class Pages {
        private final PDDocument document;
        private final Map<COSDictionary, Integer> numbers = new IdentityHashMap<>();
        /** Many entries often share one named destination. */
        private final Map<String, Integer> named = new HashMap<>();
        private final boolean complete;

        Pages(PDDocument document) {
            this.document = document;
            int count = 0;
            for (PDPage page : document.getPages()) numbers.put(page.getCOSObject(), ++count);
            // PDFBox leaves out pages without a type here, which would shift every later number.
            complete = numbers.size() == document.getNumberOfPages();
        }

        /** The 1-based page, or 0 when there is none. */
        int numberOf(@Nullable PDDestination destination) throws IOException {
            if (destination instanceof PDNamedDestination) return numberOf((PDNamedDestination) destination);
            if (!(destination instanceof PDPageDestination)) return 0;
            PDPageDestination target = (PDPageDestination) destination;
            PDPage page = target.getPage();
            if (page == null) return target.getPageNumber() + 1;
            if (!complete) return document.getPages().indexOf(page) + 1;
            Integer number = numbers.get(page.getCOSObject());
            return number == null ? 0 : number;
        }

        private int numberOf(PDNamedDestination destination) {
            String name = destination.getNamedDestination();
            Integer known = named.get(name);
            if (known != null) return known;
            int number = 0;
            try {
                number = numberOf(document.getDocumentCatalog().findNamedDestinationPage(destination));
            } catch (IOException | RuntimeException unresolved) {
                // Remembered as leading nowhere.
            }
            named.put(name, number);
            return number;
        }
    }
}
