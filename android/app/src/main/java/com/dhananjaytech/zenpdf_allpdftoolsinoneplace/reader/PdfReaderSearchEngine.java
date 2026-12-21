package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.tom_roush.pdfbox.android.PDFBoxResourceLoader;
import com.tom_roush.pdfbox.io.MemoryUsageSetting;
import com.tom_roush.pdfbox.pdmodel.PDDocument;
import com.tom_roush.pdfbox.text.PDFTextStripper;
import com.tom_roush.pdfbox.text.TextPosition;

import java.io.IOException;
import java.io.StringWriter;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * Background-only reader search.
 *
 * AndroidX PDF's built-in search creates every highlight on the main thread. A document with many
 * matches can therefore stop input dispatch long enough to produce an ANR. This implementation
 * reads one page at a time away from the UI thread and keeps, for each match, the page and the
 * rectangles its characters cover (at most {@link #MAX_MATCHES}). The reader turns those into
 * highlights once, so every match is visible on the page and the current one can be drawn apart.
 */
final class PdfReaderSearchEngine {
    static final int MAX_QUERY_CHARACTERS = 160;
    static final int MAX_RESULT_PAGES = 4_096;
    /** Matches kept with their rectangles. Past this the search stops and says it was limited. */
    static final int MAX_MATCHES = 2_000;
    private static final long PDFBOX_MEMORY_BYTES = 96L * 1024L * 1024L;

    enum Status { COMPLETE, INVALID_QUERY, CANCELLED, UNAVAILABLE }

    /** One occurrence: its 0-based page and one rectangle per line it covers. */
    static final class Match {
        final int page;
        /** left, top, right, bottom in page points from the page's top-left corner, four per rectangle. */
        final float[] rects;

        Match(int page, float[] rects) {
            this.page = page;
            this.rects = rects;
        }

        int rectCount() { return rects.length / 4; }
    }

    static final class Result {
        final Status status;
        final int[] matchingPages;
        final boolean truncated;
        final List<Match> matches;

        Result(Status status, int[] matchingPages, boolean truncated) {
            this(status, matchingPages, truncated, Collections.emptyList());
        }

        Result(Status status, int[] matchingPages, boolean truncated, List<Match> matches) {
            this.status = status;
            this.matchingPages = matchingPages;
            this.truncated = truncated;
            this.matches = Collections.unmodifiableList(matches);
        }
    }

    /** A page's text and, for each UTF-16 unit, the box it is drawn in (NaN for a separator). */
    static final class PageText {
        final String text;
        /** left, top, right, bottom per character, or null when the source has no positions. */
        @Nullable final float[] boxes;

        PageText(String text, @Nullable float[] boxes) {
            this.text = text == null ? "" : text;
            this.boxes = boxes;
            if (boxes != null && boxes.length != this.text.length() * 4) {
                throw new IllegalArgumentException("one box per character");
            }
        }
    }

    interface PageTextSource extends AutoCloseable {
        int pageCount();
        String textForPage(int zeroBasedPage) throws Exception;
        /** The page's text with character boxes. Sources without positions find pages only. */
        default PageText pageText(int zeroBasedPage) throws Exception {
            return new PageText(textForPage(zeroBasedPage), null);
        }
        @Override void close() throws Exception;
    }

    private final Context context;

    PdfReaderSearchEngine(@NonNull Context context) {
        this.context = context.getApplicationContext();
    }

    Result search(@NonNull Path snapshot, @Nullable char[] password, @Nullable String query) {
        char[] submittedPassword = password == null ? new char[0] : password;
        try {
            PDFBoxResourceLoader.init(context);
            PDDocument document = PDDocument.load(
                    snapshot.toFile(), new String(submittedPassword), searchMemory());
            try {
                return search(new PdfBoxPages(document), query);
            } catch (Exception constructorFailure) {
                document.close();
                throw constructorFailure;
            }
        } catch (Exception | LinkageError | OutOfMemoryError unavailable) {
            return new Result(Status.UNAVAILABLE, new int[0], false);
        } finally {
            Arrays.fill(submittedPassword, '\0');
        }
    }

    static MemoryUsageSetting searchMemory() {
        // PDFBox's scratch streams contain decrypted bytes. Keep them off disk even when
        // Android kills the search process before PDDocument.close() can run.
        return MemoryUsageSetting.setupMainMemoryOnly(PDFBOX_MEMORY_BYTES);
    }

    static Result search(@NonNull PageTextSource source, @Nullable String rawQuery) {
        String query = normalizedQuery(rawQuery);
        if (query == null) {
            closeQuietly(source);
            return new Result(Status.INVALID_QUERY, new int[0], false);
        }

        ArrayList<Integer> pages = new ArrayList<>();
        ArrayList<Match> matches = new ArrayList<>();
        boolean truncated = false;
        try (source) {
            int pageCount = source.pageCount();
            if (pageCount < 0) return new Result(Status.UNAVAILABLE, new int[0], false);
            for (int page = 0; page < pageCount && !truncated; page++) {
                if (Thread.currentThread().isInterrupted()) {
                    return new Result(Status.CANCELLED, new int[0], false);
                }
                PageText text = source.pageText(page);
                if (text == null) continue;
                List<int[]> found = occurrences(text.text, query);
                if (found.isEmpty()) continue;
                if (pages.size() >= MAX_RESULT_PAGES) {
                    truncated = true;
                    break;
                }
                pages.add(page);
                for (int[] range : found) {
                    if (matches.size() >= MAX_MATCHES) {
                        truncated = true;
                        break;
                    }
                    matches.add(new Match(page, lineRects(text.boxes, range[0], range[1])));
                }
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return new Result(Status.CANCELLED, new int[0], false);
        } catch (Exception unavailable) {
            return new Result(Status.UNAVAILABLE, new int[0], false);
        }

        int[] matchingPages = new int[pages.size()];
        for (int index = 0; index < pages.size(); index++) matchingPages[index] = pages.get(index);
        return new Result(Status.COMPLETE, matchingPages, truncated, matches);
    }

    /**
     * Every [start, end) range of {@code text} that matches the already-normalised query,
     * ignoring case and treating any run of whitespace as one space. Ranges index the original
     * text, so they line up with its character boxes.
     */
    static List<int[]> occurrences(@NonNull String text, @NonNull String query) {
        StringBuilder folded = new StringBuilder(text.length());
        int[] origin = new int[text.length() + 1];
        boolean lastSpace = false;
        for (int index = 0; index < text.length(); index++) {
            char value = text.charAt(index);
            if (Character.isWhitespace(value)) {
                if (lastSpace) continue;
                lastSpace = true;
                origin[folded.length()] = index;
                folded.append(' ');
            } else {
                lastSpace = false;
                origin[folded.length()] = index;
                folded.append(Character.toLowerCase(value));
            }
        }
        ArrayList<int[]> found = new ArrayList<>();
        int from = 0;
        while (from <= folded.length() - query.length()) {
            int at = folded.indexOf(query, from);
            if (at < 0) break;
            int lastFolded = at + query.length() - 1;
            int end = origin[lastFolded] + 1;
            found.add(new int[] {origin[at], end});
            from = at + query.length();
        }
        return found;
    }

    /**
     * The rectangles the characters in [start, end) cover, one per line: characters whose
     * vertical centre sits inside the previous line's band extend it, any other starts a new one.
     */
    static float[] lineRects(@Nullable float[] boxes, int start, int end) {
        if (boxes == null) return new float[0];
        ArrayList<float[]> lines = new ArrayList<>();
        float[] current = null;
        for (int index = start; index < end; index++) {
            float left = boxes[index * 4];
            float top = boxes[index * 4 + 1];
            float right = boxes[index * 4 + 2];
            float bottom = boxes[index * 4 + 3];
            if (Float.isNaN(left) || Float.isNaN(top) || Float.isNaN(right) || Float.isNaN(bottom)) continue;
            float middle = (top + bottom) / 2f;
            if (current != null && middle >= current[1] && middle <= current[3]) {
                current[0] = Math.min(current[0], left);
                current[1] = Math.min(current[1], top);
                current[2] = Math.max(current[2], right);
                current[3] = Math.max(current[3], bottom);
            } else {
                current = new float[] {left, top, right, bottom};
                lines.add(current);
            }
        }
        float[] flat = new float[lines.size() * 4];
        for (int index = 0; index < lines.size(); index++) {
            System.arraycopy(lines.get(index), 0, flat, index * 4, 4);
        }
        return flat;
    }

    @Nullable
    private static String normalizedQuery(@Nullable String rawQuery) {
        if (rawQuery == null) return null;
        String query = rawQuery.strip();
        if (query.isEmpty() || query.length() > MAX_QUERY_CHARACTERS) return null;
        StringBuilder folded = new StringBuilder(query.length());
        boolean lastSpace = false;
        for (int index = 0; index < query.length(); index++) {
            char value = query.charAt(index);
            if (Character.isISOControl(value) && !Character.isWhitespace(value)) return null;
            if (Character.isWhitespace(value)) {
                if (!lastSpace) folded.append(' ');
                lastSpace = true;
            } else {
                folded.append(Character.toLowerCase(value));
                lastSpace = false;
            }
        }
        return folded.toString();
    }

    private static void closeQuietly(PageTextSource source) {
        try { source.close(); }
        catch (Exception ignored) { }
    }

    /** Page text with the box of every character, from PDFBox's text positions. */
    private static final class PdfBoxPages implements PageTextSource {
        private final PDDocument document;
        private final PositionedStripper stripper;

        PdfBoxPages(PDDocument document) throws Exception {
            this.document = document;
            this.stripper = new PositionedStripper();
            stripper.setSortByPosition(true);
        }

        @Override public int pageCount() {
            return document.getNumberOfPages();
        }

        @Override public String textForPage(int zeroBasedPage) throws Exception {
            return pageText(zeroBasedPage).text;
        }

        @Override public PageText pageText(int zeroBasedPage) throws Exception {
            if (Thread.currentThread().isInterrupted()) throw new InterruptedException();
            int oneBasedPage = zeroBasedPage + 1;
            stripper.setStartPage(oneBasedPage);
            stripper.setEndPage(oneBasedPage);
            stripper.reset();
            stripper.writeText(document, new StringWriter());
            return stripper.result();
        }

        @Override public void close() throws Exception {
            document.close();
        }
    }

    /**
     * Collects each glyph's box as PDFTextStripper writes it. Separators the stripper adds
     * between words and lines get no box, so a match across a line break is still found.
     */
    private static final class PositionedStripper extends PDFTextStripper {
        private final StringBuilder text = new StringBuilder();
        private float[] boxes = new float[1024];

        PositionedStripper() throws IOException {
            super();
        }

        void reset() {
            text.setLength(0);
        }

        PageText result() {
            return new PageText(text.toString(), Arrays.copyOf(boxes, text.length() * 4));
        }

        private void append(char value, float left, float top, float right, float bottom) {
            int at = text.length();
            if ((at + 1) * 4 > boxes.length) boxes = Arrays.copyOf(boxes, Math.max(boxes.length * 2, (at + 1) * 4));
            text.append(value);
            boxes[at * 4] = left;
            boxes[at * 4 + 1] = top;
            boxes[at * 4 + 2] = right;
            boxes[at * 4 + 3] = bottom;
        }

        private void appendSeparator() {
            append(' ', Float.NaN, Float.NaN, Float.NaN, Float.NaN);
        }

        @Override
        protected void writeString(String ignored, List<TextPosition> positions) {
            for (TextPosition position : positions) {
                String unicode = position.getUnicode();
                if (unicode == null || unicode.isEmpty()) continue;
                float height = position.getHeightDir();
                if (!(height > 0f)) height = position.getFontSizeInPt();
                float left = position.getXDirAdj();
                float baseline = position.getYDirAdj();
                float right = left + position.getWidthDirAdj();
                // The glyph's box from a little above its cap height to just below its baseline.
                float top = baseline - height * 1.15f;
                float bottom = baseline + height * 0.3f;
                for (int index = 0; index < unicode.length(); index++) {
                    append(unicode.charAt(index), left, top, right, bottom);
                }
            }
        }

        @Override
        protected void writeWordSeparator() {
            appendSeparator();
        }

        @Override
        protected void writeLineSeparator() {
            appendSeparator();
        }

        @Override
        protected void writeParagraphStart() { }

        @Override
        protected void writeParagraphEnd() {
            appendSeparator();
        }

        @Override
        protected void writePageStart() { }

        @Override
        protected void writePageEnd() {
            appendSeparator();
        }
    }
}
