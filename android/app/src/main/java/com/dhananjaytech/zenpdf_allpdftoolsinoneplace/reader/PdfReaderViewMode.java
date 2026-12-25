package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.annotation.NonNull;

/** How the reader shows a PDF, as last chosen in "Go to": one long scroll, or page by page. */
final class PdfReaderViewMode {
    private static final String PREFERENCES = "pdfchef.reader.view";
    private static final String PAGE_BY_PAGE = "pageByPage";

    private PdfReaderViewMode() { }

    @NonNull
    static SharedPreferences store(@NonNull Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }

    static boolean isPageByPage(@NonNull SharedPreferences store) {
        return store.getBoolean(PAGE_BY_PAGE, false);
    }

    static void remember(@NonNull SharedPreferences store, boolean pageByPage) {
        store.edit().putBoolean(PAGE_BY_PAGE, pageByPage).apply();
    }
}
