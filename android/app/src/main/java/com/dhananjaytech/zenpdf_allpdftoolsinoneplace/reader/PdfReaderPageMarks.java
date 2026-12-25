package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import android.graphics.BlendMode;
import android.graphics.Canvas;
import android.graphics.Paint;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.pdf.Highlight;
import androidx.pdf.PdfRect;

import java.util.Arrays;
import java.util.List;

/**
 * The search marks on one page. They are multiplied onto it, as PdfView does, so the text under
 * them stays black.
 */
final class PdfReaderPageMarks {
    static final PdfReaderPageMarks NONE = new PdfReaderPageMarks(new float[0], new int[0]);

    /** Left, top, right and bottom of each mark, in page points. */
    private final float[] places;
    private final int[] colors;

    private PdfReaderPageMarks(float[] places, int[] colors) {
        this.places = places;
        this.colors = colors;
    }

    @NonNull
    static PdfReaderPageMarks on(int page, @NonNull List<Highlight> highlights) {
        float[] places = new float[highlights.size() * 4];
        int[] colors = new int[highlights.size()];
        int count = 0;
        for (Highlight highlight : highlights) {
            PdfRect area = highlight.getArea();
            if (area.getPageNum() != page) continue;
            places[count * 4] = area.getLeft();
            places[count * 4 + 1] = area.getTop();
            places[count * 4 + 2] = area.getRight();
            places[count * 4 + 3] = area.getBottom();
            colors[count++] = highlight.getColor();
        }
        return count == 0 ? NONE
                : new PdfReaderPageMarks(Arrays.copyOf(places, count * 4), Arrays.copyOf(colors, count));
    }

    boolean isEmpty() { return colors.length == 0; }

    /** Marks a page drawn from {@code left}, {@code top} with {@code scale} pixels per point. */
    void draw(@NonNull Canvas canvas, float left, float top, float scale) {
        if (isEmpty()) return;
        Paint paint = new Paint();
        paint.setBlendMode(BlendMode.MULTIPLY);
        for (int index = 0; index < colors.length; index++) {
            paint.setColor(colors[index]);
            canvas.drawRect(left + places[index * 4] * scale, top + places[index * 4 + 1] * scale,
                    left + places[index * 4 + 2] * scale, top + places[index * 4 + 3] * scale, paint);
        }
    }

    @Override public boolean equals(@Nullable Object other) {
        return other instanceof PdfReaderPageMarks
                && Arrays.equals(places, ((PdfReaderPageMarks) other).places)
                && Arrays.equals(colors, ((PdfReaderPageMarks) other).colors);
    }

    @Override public int hashCode() { return 31 * Arrays.hashCode(places) + Arrays.hashCode(colors); }
}
