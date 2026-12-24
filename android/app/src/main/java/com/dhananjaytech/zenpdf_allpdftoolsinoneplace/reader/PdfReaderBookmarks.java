package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;
import java.util.function.BooleanSupplier;

/**
 * The rules of the reader's "Go to" card: the PDF's outline as a flat, limited list of bookmarks,
 * the bookmark being read, and the page number a person types. The limits are the web reader's
 * (services/readerBookmarks.ts). No Android or PDFBox class is used here, so all of it is unit
 * tested.
 */
final class PdfReaderBookmarks {
    /** A list longer than this is cut: the card is a way to jump, not a second document. */
    static final int MAX_BOOKMARKS = 2_000;
    /** Entries looked at, shown or not, so a file with 100,000 dead entries is not walked to its end. */
    static final int MAX_ENTRIES_READ = 10_000;
    static final int MAX_DEPTH = 32;
    static final int MAX_LEVEL = 12;
    static final int MAX_TITLE_LENGTH = 300;
    private static final int MAX_TYPED_DIGITS = 9;
    /**
     * PDFBox reads the whole file into memory, and here nobody asked for it, so the limit is about
     * half the one for a verified copy (PdfVerifiedCopy.MAX_SOURCE_BYTES), which a person starts.
     */
    static final long MAX_DOCUMENT_BYTES = 60L * 1024L * 1024L;

    /** One row of the list. */
    static final class Bookmark {
        final String title;
        /** 1-based page. */
        final int page;
        /** 0 for a top-level entry. */
        final int level;

        Bookmark(@NonNull String title, int page, int level) {
            this.title = title;
            this.page = page;
            this.level = level;
        }
    }

    /** One outline entry of a PDF, as its source gives it. Any call may fail on a damaged file. */
    interface Entry {
        /** The object the entry is stored in: the same object again means the outline loops. */
        @NonNull Object identity();
        @Nullable String title();
        /** The 1-based page the entry leads to, or 0 when it leads to no page of this file. */
        int page() throws Exception;
        @Nullable Entry firstChild();
        @Nullable Entry nextSibling();
    }

    private PdfReaderBookmarks() { }

    /** Whether the document may be read for its bookmarks: PDFBox needs a multiple of its size. */
    static boolean fits(long sizeBytes, long freeHeapBytes) {
        return sizeBytes > 0 && sizeBytes <= MAX_DOCUMENT_BYTES && sizeBytes <= freeHeapBytes / 3;
    }

    /**
     * Adds the bookmarks that lead to a page of this file to {@code out}, in the PDF's order. An
     * entry that leads nowhere is left out and its sub-entries take its level. Reading stops when
     * {@code wanted} says no; what was read until then stays in {@code out}.
     */
    static void flatten(@Nullable Entry first, int pageCount, @NonNull BooleanSupplier wanted,
            @NonNull List<Bookmark> out) {
        new Walk(pageCount, wanted, out).siblings(first, 0, 1);
    }

    private static final class Walk {
        private final int pageCount;
        private final BooleanSupplier wanted;
        private final List<Bookmark> out;
        private final Set<Object> seen = Collections.newSetFromMap(new IdentityHashMap<>());

        Walk(int pageCount, BooleanSupplier wanted, List<Bookmark> out) {
            this.pageCount = pageCount;
            this.wanted = wanted;
            this.out = out;
        }

        /** {@code level} is where an entry is shown; {@code depth} is how deep it really is. */
        void siblings(@Nullable Entry first, int level, int depth) {
            for (Entry entry = first; entry != null; entry = next(entry)) {
                if (out.size() >= MAX_BOOKMARKS || seen.size() >= MAX_ENTRIES_READ
                        || !wanted.getAsBoolean()) return;
                // Entries are a linked list: after one seen before, the rest was seen too.
                if (!seen.add(entry.identity())) return;
                String title = title(entry);
                int page = title.isEmpty() ? 0 : page(entry);
                boolean shown = page >= 1 && page <= pageCount;
                if (shown) out.add(new Bookmark(title, page, level));
                if (depth < MAX_DEPTH) {
                    siblings(child(entry), shown ? Math.min(MAX_LEVEL, level + 1) : level, depth + 1);
                }
            }
        }

        private static String title(Entry entry) {
            try { return cleanTitle(entry.title()); }
            catch (RuntimeException unreadable) { return ""; }
        }

        private static int page(Entry entry) {
            try { return entry.page(); }
            catch (Exception unresolved) { return 0; }
        }

        @Nullable
        private static Entry child(Entry entry) {
            try { return entry.firstChild(); }
            catch (RuntimeException unreadable) { return null; }
        }

        @Nullable
        private static Entry next(Entry entry) {
            try { return entry.nextSibling(); }
            catch (RuntimeException unreadable) { return null; }
        }
    }

    /** One line, with single spaces, of at most {@link #MAX_TITLE_LENGTH} characters. */
    @NonNull
    static String cleanTitle(@Nullable String raw) {
        if (raw == null) return "";
        StringBuilder title = new StringBuilder();
        boolean space = false;
        int limit = Math.min(raw.length(), MAX_TITLE_LENGTH * 4);
        for (int index = 0; index < limit && title.length() < MAX_TITLE_LENGTH; index++) {
            char unit = raw.charAt(index);
            if (Character.isWhitespace(unit) || Character.isSpaceChar(unit) || Character.isISOControl(unit)) {
                space = title.length() > 0;
                continue;
            }
            if (space) {
                // A space that would be the last character is left out with what follows it.
                if (title.length() == MAX_TITLE_LENGTH - 1) break;
                title.append(' ');
                space = false;
            }
            title.append(unit);
        }
        int last = title.length() - 1;
        // Half of a character outside the basic plane draws as a box.
        if (last >= 0 && Character.isHighSurrogate(title.charAt(last))) title.setLength(last);
        return title.toString();
    }

    /** The bookmark the page is in: the one that starts latest at or before it; -1 before the first. */
    static int currentIndex(@NonNull List<Bookmark> bookmarks, int page) {
        int current = -1;
        for (int index = 0; index < bookmarks.size(); index++) {
            int start = bookmarks.get(index).page;
            if (start <= page && (current == -1 || start >= bookmarks.get(current).page)) current = index;
        }
        return current;
    }

    /**
     * The page a person typed, or 0 when it is not a page of this file. Digits of any script count
     * (an Arabic or Hindi keyboard can type its own), spaces around the number do not.
     */
    static int parsePage(@Nullable String text, int pageCount) {
        if (text == null) return 0;
        String typed = text.trim();
        int digits = typed.codePointCount(0, typed.length());
        if (digits == 0 || digits > MAX_TYPED_DIGITS) return 0;
        int page = 0;
        for (int index = 0; index < typed.length(); ) {
            int character = typed.codePointAt(index);
            int digit = Character.digit(character, 10);
            if (digit < 0) return 0;
            page = page * 10 + digit;
            index += Character.charCount(character);
        }
        return page >= 1 && page <= pageCount ? page : 0;
    }
}
