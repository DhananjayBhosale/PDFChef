package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import androidx.annotation.NonNull;

import java.util.Iterator;
import java.util.LinkedHashMap;

/**
 * Where the reader was in each PDF, for as long as the app's process lives. A person who reads to
 * page 14, opens a tool and comes back is put back on page 14.
 *
 * Nothing here is written to storage, saved state or logs, so there is no reading history to find
 * or to clear. The key is the document's opaque ref and its size: no name, path or content. The
 * reader never keeps a place for a password-protected document.
 */
final class PdfReaderPlaces {
    static final int MAX_PLACES = 50;
    /** Oldest first: a place that is stored again moves to the end. */
    private static final LinkedHashMap<String, Integer> PLACES = new LinkedHashMap<>();

    private PdfReaderPlaces() { }

    @NonNull
    static String key(@NonNull String ref, long sizeBytes) {
        return ref + ":" + sizeBytes;
    }

    /** The 1-based page the document was left on, or 0 when none is kept. */
    static synchronized int recall(@NonNull String key) {
        Integer page = PLACES.get(key);
        return page == null ? 0 : page;
    }

    static synchronized void remember(@NonNull String key, int page) {
        PLACES.remove(key);
        // Page 1 is where every file opens anyway.
        if (page <= 1) return;
        PLACES.put(key, page);
        Iterator<String> oldest = PLACES.keySet().iterator();
        while (PLACES.size() > MAX_PLACES) {
            oldest.next();
            oldest.remove();
        }
    }

    static synchronized void forget(@NonNull String key) {
        PLACES.remove(key);
    }

    static synchronized void clearForTest() {
        PLACES.clear();
    }
}
