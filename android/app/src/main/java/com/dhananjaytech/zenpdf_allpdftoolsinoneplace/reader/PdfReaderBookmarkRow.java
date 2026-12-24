package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import android.content.Context;
import android.graphics.Typeface;
import android.util.AttributeSet;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.R;

/**
 * One bookmark in the "Go to" card. It is a view of its own only to tell a screen reader which
 * bookmark is the current one: the list sets the selected state of its rows itself.
 */
public final class PdfReaderBookmarkRow extends LinearLayout {
    /** Deeper levels keep this indent, so a title always has room. */
    private static final int MAX_INDENT_LEVEL = 3;
    private static final int INDENT_DP = 16;

    private TextView titleView;
    private TextView pageView;
    private int basePaddingStart;
    private boolean current;

    public PdfReaderBookmarkRow(@NonNull Context context, @Nullable AttributeSet attributes) {
        super(context, attributes);
    }

    @Override
    protected void onFinishInflate() {
        super.onFinishInflate();
        titleView = findViewById(R.id.pdf_reader_bookmark_title);
        pageView = findViewById(R.id.pdf_reader_bookmark_page);
        basePaddingStart = getPaddingStart();
    }

    void bind(@NonNull PdfReaderBookmarks.Bookmark bookmark, @NonNull String page,
            @NonNull String description, boolean isCurrent) {
        current = isCurrent;
        titleView.setText(bookmark.title);
        pageView.setText(page);
        setContentDescription(description);
        titleView.setTextColor(getContext().getColor(
                isCurrent ? R.color.pdf_reader_accent : R.color.pdf_reader_text_primary));
        pageView.setTextColor(getContext().getColor(
                isCurrent ? R.color.pdf_reader_accent : R.color.pdf_reader_text_secondary));
        // Not by colour alone.
        titleView.setTypeface(Typeface.DEFAULT, isCurrent ? Typeface.BOLD : Typeface.NORMAL);
        int indent = Math.round(Math.min(bookmark.level, MAX_INDENT_LEVEL) * INDENT_DP
                * getResources().getDisplayMetrics().density);
        setPaddingRelative(basePaddingStart + indent, getPaddingTop(), getPaddingEnd(), getPaddingBottom());
    }

    @Override
    public void onInitializeAccessibilityNodeInfo(AccessibilityNodeInfo info) {
        super.onInitializeAccessibilityNodeInfo(info);
        info.setSelected(current);
    }
}
