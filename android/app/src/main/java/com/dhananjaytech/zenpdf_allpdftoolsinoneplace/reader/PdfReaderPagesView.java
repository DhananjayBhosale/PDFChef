package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorMatrix;
import android.graphics.ColorMatrixColorFilter;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.PointF;
import android.graphics.Rect;
import android.graphics.RectF;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Size;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.VelocityTracker;
import android.view.View;
import android.view.WindowInsets;
import android.view.accessibility.AccessibilityManager;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.animation.PathInterpolator;
import android.widget.FrameLayout;
import android.widget.OverScroller;
import android.widget.ProgressBar;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.pdf.Highlight;
import androidx.pdf.PdfDocument;
import androidx.pdf.PdfPoint;

import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.R;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader.PdfReaderPagePictures.Picture;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader.PdfReaderPagePictures.Room;

import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/**
 * "Page by page": one page at a time, whole in its frame, that turns like a sheet of paper to the
 * next. What components/UI/TurningPage.tsx is to the web reader. It lies over the viewer, which
 * keeps the document; it goes, with all it holds, when it leaves the window.
 */
@SuppressLint("ViewConstructor")
final class PdfReaderPagesView extends FrameLayout {
    /** Pages count from 0. */
    interface Host {
        /** This page is the one being read from now on. Its picture may still be on the way. */
        void onPageTurned(int page);

        /** The page is in view. */
        void onPageShown(int page);

        /**
         * A tap, at {@code point} where it met the page. With {@code turns} it asked for another
         * page, unless there is a link: {@link #settleTap} says which.
         */
        void onTap(@Nullable PdfPoint point, boolean turns);
    }

    private static final int MARGIN_DP = 10;
    private static final int SHADOW_DP = 10;
    private static final int SHADOW_DOWN_DP = 4;
    private static final int SHADOW_COLOR = 0x29000000;
    /** --duration-page, --duration-turn, --duration-transition and --duration-tap of the web app. */
    private static final long PAGE_MS = 620;
    private static final long FLAT_MS = 320;
    private static final long GLIDE_MS = 220;
    private static final long FADE_MS = 120;
    /** Turns closer together than this leaf through the file: the sheets turn in half the time. */
    private static final long LEAFING_MS = 700;
    /** The longest a turn waits for the graphics chip to have the page; then the page turns flat. */
    private static final long SHEET_WAIT_MS = 150;
    /** A page that takes longer than this to draw says so, over the page still in view. */
    private static final long SLOW_PAGE_MS = 200;
    /** The longest a tap at the side waits to hear whether it met a link. */
    private static final long LINK_WAIT_MS = 120;
    /** A zoomed page that has rested this long is drawn again, as sharp as the screen. */
    private static final long SHARP_AFTER_MS = 120;
    /** A finger that has gone this far is pulling, not tapping. */
    private static final int SLOP_DP = 8;
    private static final float DOUBLE_TAP_ZOOM = 2.5f;
    /** Closer to whole than this, the page goes back to whole. */
    private static final float NEARLY_WHOLE = 1.05f;
    /** How far the eye is from a page that turns flat, in dp. */
    private static final int EYE_DP = 1800;
    /** --ease-settle. */
    private static final PathInterpolator SETTLE = new PathInterpolator(0.22f, 1f, 0.36f, 1f);

    private final Host host;
    private final int total;
    private final float density;
    /** What waits for a while; closing empties it. */
    private final Handler main = new Handler(Looper.getMainLooper());
    /** Pictures on their way back from the background: each is taken in or given back, also after closing. */
    private final Handler arrivals = new Handler(Looper.getMainLooper());
    private final ExecutorService background = Executors.newSingleThreadExecutor(work -> {
        Thread thread = new Thread(work, "pdfchef-reader-pages");
        thread.setDaemon(true);
        return thread;
    });
    private final PdfReaderPagePainter painter;
    private final PdfReaderPagePictures<Bitmap> pictures;
    /** Null where pages turn flat. */
    @Nullable private PdfReaderPaper paper;
    private final ProgressBar progress;
    private boolean closed;

    /** The page asked for. */
    private int asked;
    /** The page in view, or the one a sheet is about to show. */
    @Nullable private Picture<Bitmap> shown;
    /** What lies in the frame, under any sheets. */
    @Nullable private Picture<Bitmap> base;
    /** What will lie there once the newest sheet covers it. */
    @Nullable private Picture<Bitmap> under;
    /** The page being left while it turns flat or fades. */
    @Nullable private Picture<Bitmap> leaving;
    private boolean leavingForward;
    private boolean leavingFades;
    @Nullable private ValueAnimator flat;
    /** Counts what the page in view waits for, and the sheets that took off: a late answer to an older one is dropped. */
    private int bringing;
    private int turns;
    /** The page asked for was asked while this one was zoomed: it does not turn. */
    private boolean plainly;
    private long turnedAt = -LEAFING_MS;

    private List<Highlight> highlights = Collections.emptyList();
    private final Map<Integer, PdfReaderPageMarks> marks = new HashMap<>();
    @Nullable private String pageText;

    private float zoom = 1f;
    private float panX;
    private float panY;
    @Nullable private ValueAnimator glide;
    private final OverScroller scroller;
    /** The part of the zoomed page in sight, at the screen's own resolution, and where it lies, as shares of the page. */
    @Nullable private Bitmap sharp;
    private final RectF sharpPlace = new RectF();
    private volatile int sharpAsked;

    private int keyboard;
    /** How much of this view the keyboard covers. */
    private int covered;

    private final GestureDetector taps;
    private final ScaleGestureDetector pinch;
    @Nullable private VelocityTracker speed;
    private float downX;
    private float downY;
    private float focusX;
    private float focusY;
    /** This finger may still take hold of the page. */
    private boolean mayPull;
    /** This finger has gone too far to be a tap. */
    private boolean moved;
    /** The page this finger pulls at, or -1. */
    private int pulling = -1;
    private float pullFrom;
    private float pullTo;
    private int pullWay;
    /** The sheet in the finger, or null where a swipe turns the page. */
    @Nullable private PdfReaderPaper.Held held;
    /** The last tap was at the side: it is answered already. */
    private boolean sideTap;
    /** The page a tap at the side asked for while its link is looked up, or -1. */
    private int tapped = -1;

    private final Runnable showProgress = this::showProgress;
    private final Runnable sharpen = this::sharpen;
    private final Runnable turnTapped = () -> settleTap(true);

    private final Paint paperPaint = new Paint();
    private final Paint picturePaint = new Paint(Paint.FILTER_BITMAP_FLAG);
    private final Paint layerPaint = new Paint();
    private final Matrix leaf = new Matrix();

    PdfReaderPagesView(@NonNull Context context, @NonNull PdfDocument document, int total, int page, @NonNull Host host) {
        super(context);
        this.host = host;
        this.total = total;
        asked = page;
        density = getResources().getDisplayMetrics().density;
        painter = new PdfReaderPagePainter(document);
        pictures = new PdfReaderPagePictures<>(painter, background, arrivals::post, this::onPicture);
        scroller = new OverScroller(context);
        taps = new GestureDetector(context, new Taps());
        taps.setIsLongpressEnabled(false);
        pinch = new ScaleGestureDetector(context, new Pinch());
        pinch.setQuickScaleEnabled(false);
        paperPaint.setColor(Color.WHITE);
        paperPaint.setShadowLayer(SHADOW_DP * density, 0, SHADOW_DOWN_DP * density, SHADOW_COLOR);

        setWillNotDraw(false);
        setFocusable(true);
        setFocusableInTouchMode(true);
        setDefaultFocusHighlightEnabled(false);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_YES);
        setContentDescription(label());
        if (motion() && PdfReaderPaper.slowTurns < 2) {
            paper = new PdfReaderPaper(context, pictures, new PdfReaderPaper.Host() {
                @Override public void onPaperReady() { prepareSheets(); }
                @Override public void onSheetsDown() { sheetsDown(); }
            });
            paper.view.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
            addView(paper.view);
        }
        progress = new ProgressBar(context);
        progress.setIndeterminateTintList(ColorStateList.valueOf(context.getColor(R.color.pdf_reader_accent)));
        progress.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        progress.setVisibility(GONE);
        addView(progress, new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        main.postDelayed(showProgress, SLOW_PAGE_MS);
    }

    private static boolean motion() { return ValueAnimator.areAnimatorsEnabled(); }

    private boolean mirror() { return getLayoutDirection() == LAYOUT_DIRECTION_RTL; }

    /* ------------------------------------------------------------- pages -- */

    /** Turns to a page: one turn, however far away it is. */
    void turnTo(int page) {
        if (page == asked || page < 0 || page >= total || closed) return;
        plainly = zoom != 1f;
        askFor(page);
        // The page in view stays until the next one is there.
        bring();
    }

    /** Turns to the page and brings the point into view where the page is zoomed. */
    void reveal(@NonNull PdfPoint point) {
        if (point.getPageNum() != asked) {
            turnTo(point.getPageNum());
        } else if (zoom > 1f && shown != null && shown.page == asked) {
            Rect box = placeOf(shown);
            float x = box.left + point.getX() / shown.pageWidth * box.width();
            float y = box.top + point.getY() / shown.pageHeight * box.height();
            glideTo(zoom, (middleX() - x) * zoom, (middleY() - y) * zoom);
        }
    }

    /** The search marks to print on the pages. */
    void setMarks(@NonNull List<Highlight> now) {
        if (highlights.isEmpty() && now.isEmpty()) return;
        highlights = now;
        marks.clear();
        invalidate();
        prepareSheets();
    }

    private PdfReaderPageMarks marksOn(int page) {
        return marks.computeIfAbsent(page, wanted -> PdfReaderPageMarks.on(wanted, highlights));
    }

    /** From here on this is the page being read. */
    private void askFor(int page) {
        asked = page;
        pageText = null;
        stopZoom();
        pictures.around(page, 1, room());
        setContentDescription(label());
        announceForAccessibility(label());
        host.onPageTurned(page);
    }

    private String label() { return getContext().getString(R.string.pdf_reader_page_of, asked + 1, total); }

    /** Shows the page asked for as soon as its picture, and the sheet that is to turn, are there. */
    private void bring() {
        bringing++;
        Picture<Bitmap> next = pictures.at(asked);
        pictures.draw(asked);
        main.removeCallbacks(showProgress);
        if (next == null) {
            if (shown == null || shown.page != asked) main.postDelayed(showProgress, SLOW_PAGE_MS);
            return;
        }
        if (shown != null && shown.page == asked) {
            replace(next);
            return;
        }
        PdfReaderPaper sheets = paperTo(next);
        if (sheets != null) {
            Picture<Bitmap> sheet = next.page > shown.page ? shown : next;
            if (!sheets.has(sheet, marksOn(sheet.page))) {
                int mine = bringing;
                Runnable go = () -> {
                    if (mine != bringing || closed) return;
                    bringing++;
                    show(next);
                };
                main.postDelayed(go, SHEET_WAIT_MS);
                sheets.prepare(sheet, marksOn(sheet.page), go);
                return;
            }
        }
        show(next);
    }

    private void onPicture(@NonNull Picture<Bitmap> picture) {
        if (picture.page == asked) bring();
        else prepareSheets();
    }

    /** The sheets, where the page in view can turn to this one. A turn between pages of another shape would not cover them. */
    @Nullable
    private PdfReaderPaper paperTo(@NonNull Picture<Bitmap> next) {
        if (paper == null || shown == null || plainly || !motion() || !sameShape(shown, next)) return null;
        if (!paper.isUseless()) return paper;
        dropPaper();
        return null;
    }

    private static boolean sameShape(@NonNull Picture<Bitmap> a, @NonNull Picture<Bitmap> b) {
        return PdfReaderPaperMath.sameShape(a.pageWidth, a.pageHeight, b.pageWidth, b.pageHeight);
    }

    private void dropPaper() {
        PdfReaderPaper old = paper;
        paper = null;
        if (old == null) return;
        old.close();
        removeView(old.view);
    }

    /** Puts a page in the frame. Another page than the one there turns: as a sheet of paper, or flat where that cannot be drawn. */
    private void show(@NonNull Picture<Bitmap> next) {
        main.removeCallbacks(showProgress);
        progress.setVisibility(GONE);
        Picture<Bitmap> old = shown;
        PdfReaderPaper sheets = paperTo(next);
        endFlat();
        if (old == null || plainly || !motion()) {
            endSheets();
            setShown(next);
            setBase(next);
        } else {
            boolean forward = next.page > old.page;
            Picture<Bitmap> sheet = forward ? old : next;
            if (sheets != null && sheets.has(sheet, marksOn(sheet.page))) {
                sheets.makeWay(forward);
                setShown(next);
                setUnder(next);
                long now = SystemClock.uptimeMillis();
                long ms = now - turnedAt < LEAFING_MS ? PAGE_MS / 2 : PAGE_MS;
                turnedAt = now;
                sheets.turn(sheet, forward, mirror(), placeOf(sheet), ms, covers(forward));
            } else {
                endSheets();
                // Taken before the frame lets go of it: a page passed by quickly is given back at once.
                setLeaving(old);
                setShown(next);
                setBase(next);
                startFlat(old, forward);
            }
        }
        plainly = false;
        pageShown();
    }

    /**
     * What happens once the newest sheet lies over the page. Going forward the next page appears
     * under it only then, so it is never seen too early; going back the page being left stays
     * until the sheet has covered it.
     */
    private Runnable covers(boolean forward) {
        int mine = ++turns;
        return () -> { if (forward && mine == turns && under != null) setBase(under); };
    }

    /** Every sheet is down, or was ended: the frame shows the page in view itself. */
    private void sheetsDown() {
        turns++;
        setBase(shown);
        setUnder(null);
        prepareSheets();
    }

    /** The same page, drawn again for a frame of another size. */
    private void replace(@NonNull Picture<Bitmap> next) {
        main.removeCallbacks(showProgress);
        progress.setVisibility(GONE);
        if (next == shown) return;
        if (under != null && under.page == next.page) setUnder(next);
        boolean lies = base != null && base.page == next.page;
        setShown(next);
        if (lies || paper == null || !paper.isTurning()) setBase(next);
        pageShown();
    }

    private void pageShown() {
        drawNeighbours();
        prepareSheets();
        if (zoom > 1f) sharpenSoon();
        readPage();
        host.onPageShown(asked);
    }

    /** The pages next to the one in view are drawn while it is read, so a tap or a finger finds them ready. */
    private void drawNeighbours() {
        pictures.draw(asked + 1 < total ? asked + 1 : asked);
        pictures.draw(asked > 0 ? asked - 1 : asked);
    }

    /** Gives the graphics chip the pages that may turn next. Not while sheets are in the air: that would hold them up. */
    private void prepareSheets() {
        PdfReaderPaper to = paper;
        Picture<Bitmap> here = shown;
        if (to == null || here == null || closed) return;
        to.keep(picture -> picture == here || pictures.at(picture.page) == picture);
        if (to.isTurning()) return;
        if (to.isUseless()) {
            dropPaper();
            return;
        }
        for (int page : new int[] {here.page, here.page + 1, here.page - 1}) {
            Picture<Bitmap> picture = page == here.page ? here : pictures.at(page);
            if (picture != null && sameShape(here, picture)) to.prepare(picture, marksOn(page), null);
        }
    }

    private void showProgress() { progress.setVisibility(VISIBLE); }

    private void setShown(@Nullable Picture<Bitmap> next) {
        Picture<Bitmap> old = shown;
        shown = next;
        swap(old, next);
    }

    private void setBase(@Nullable Picture<Bitmap> next) {
        Picture<Bitmap> old = base;
        if (old == next) return;
        base = next;
        swap(old, next);
        invalidate();
    }

    private void setUnder(@Nullable Picture<Bitmap> next) {
        Picture<Bitmap> old = under;
        under = next;
        swap(old, next);
    }

    private void setLeaving(@Nullable Picture<Bitmap> next) {
        Picture<Bitmap> old = leaving;
        leaving = next;
        swap(old, next);
        invalidate();
    }

    private void swap(@Nullable Picture<Bitmap> old, @Nullable Picture<Bitmap> next) {
        if (next != null) pictures.hold(next);
        if (old != null) pictures.release(old);
    }

    /* ------------------------------------------------------------ places -- */

    /** The room a page is drawn for. The keyboard comes and goes; pages are not drawn again for it. */
    private Room room() {
        int margins = 2 * Math.round(MARGIN_DP * density);
        return new Room(getWidth() - margins, getHeight() - margins);
    }

    private float middleX() { return getWidth() / 2f; }

    private float middleY() { return (getHeight() - covered) / 2f; }

    /** Where a page lies while it is seen whole. */
    private Rect placeOf(@NonNull Picture<Bitmap> picture) {
        Room room = room();
        int[] size = PdfReaderPaperMath.fit(picture.pageWidth, picture.pageHeight,
                Math.max(1, room.width), Math.max(1, room.height - covered));
        int left = (getWidth() - size[0]) / 2;
        int top = (getHeight() - covered - size[1]) / 2;
        return new Rect(left, top, left + size[0], top + size[1]);
    }

    @Override
    protected void onSizeChanged(int width, int height, int oldWidth, int oldHeight) {
        super.onSizeChanged(width, height, oldWidth, oldHeight);
        if (closed || room().isEmpty()) return;
        endMoves();
        stopZoom();
        pictures.around(asked, 1, room());
        bring();
        if (shown != null) drawNeighbours();
        invalidate();
    }

    @Override
    protected void onLayout(boolean changed, int left, int top, int right, int bottom) {
        super.onLayout(changed, left, top, right, bottom);
        measureKeyboard();
    }

    @Override
    public WindowInsets onApplyWindowInsets(WindowInsets insets) {
        keyboard = WindowInsetsCompat.toWindowInsetsCompat(insets).getInsets(WindowInsetsCompat.Type.ime()).bottom;
        measureKeyboard();
        return super.onApplyWindowInsets(insets);
    }

    private void measureKeyboard() {
        int now = 0;
        if (keyboard > 0) {
            int[] at = new int[2];
            getLocationInWindow(at);
            now = Math.max(0, keyboard - (getRootView().getHeight() - at[1] - getHeight()));
        }
        if (now == covered) return;
        covered = now;
        endMoves();
        stopZoom();
        invalidate();
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        ViewCompat.requestApplyInsets(this);
    }

    /** In the background only the page in view is kept. */
    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        super.onWindowVisibilityChanged(visibility);
        if (closed || shown == null) return;
        if (visibility == VISIBLE) {
            pictures.around(asked, 1, room());
            bring();
            drawNeighbours();
            prepareSheets();
            if (zoom > 1f) sharpenSoon();
            return;
        }
        endMoves();
        dropSharp();
        pictures.around(asked, 0, room());
        if (paper != null) paper.keep(picture -> false);
    }

    @Override
    protected void onDetachedFromWindow() {
        super.onDetachedFromWindow();
        close();
    }

    private void close() {
        if (closed) return;
        closed = true;
        endMoves();
        main.removeCallbacksAndMessages(null);
        stopZoom();
        PdfReaderPaper old = paper;
        paper = null;
        if (old != null) old.close();
        setShown(null);
        setBase(null);
        setUnder(null);
        // Drawing for this view stops here; a picture that still arrives is given back at once.
        background.shutdownNow();
        pictures.close();
        if (speed != null) speed.recycle();
        speed = null;
    }

    /** Every turn is over at once, whoever turned it. */
    private void endMoves() {
        settleTap(false);
        held = null;
        pulling = -1;
        mayPull = false;
        endFlat();
        endSheets();
    }

    private void endSheets() {
        if (paper != null) paper.finish();
    }

    /* ----------------------------------------------------------- drawing -- */

    @Override
    protected void onDraw(@NonNull Canvas canvas) {
        super.onDraw(canvas);
        if (base == null) return;
        canvas.save();
        canvas.translate(middleX() + panX, middleY() + panY);
        canvas.scale(zoom, zoom);
        canvas.translate(-middleX(), -middleY());
        if (leaving == null || flat == null) {
            drawPage(canvas, base);
        } else {
            float part = (float) flat.getAnimatedValue();
            if (leavingFades) {
                drawPage(canvas, base);
                drawLayer(canvas, leaving, 1, 1 - part);
            } else if (leavingForward) {
                // The page under the leaf lies in its shadow until the leaf is away.
                drawLayer(canvas, base, .8f + .2f * part, 1);
                drawLeaf(canvas, leaving, part);
            } else {
                drawLayer(canvas, leaving, 1 - .2f * part, 1);
                drawLeaf(canvas, base, 1 - part);
            }
        }
        canvas.restore();
    }

    private void drawPage(@NonNull Canvas canvas, @NonNull Picture<Bitmap> picture) {
        Rect box = placeOf(picture);
        canvas.drawRect(box, paperPaint);
        canvas.drawBitmap(picture.image, null, box, picturePaint);
        if (sharp != null) {
            canvas.drawBitmap(sharp, null, new RectF(
                    box.left + sharpPlace.left * box.width(), box.top + sharpPlace.top * box.height(),
                    box.left + sharpPlace.right * box.width(), box.top + sharpPlace.bottom * box.height()), picturePaint);
        }
        marksOn(picture.page).draw(canvas, box.left, box.top, (float) box.width() / picture.pageWidth);
    }

    private void drawLayer(@NonNull Canvas canvas, @NonNull Picture<Bitmap> picture, float light, float alpha) {
        ColorMatrix dimmed = new ColorMatrix();
        dimmed.setScale(light, light, light, 1);
        layerPaint.setColorFilter(new ColorMatrixColorFilter(dimmed));
        layerPaint.setAlpha(Math.round(alpha * 255));
        canvas.saveLayer(null, layerPaint);
        drawPage(canvas, picture);
        canvas.restore();
    }

    /** A page turning about the edge its lines start from, {@code lifted} from 0 (flat) to 1 (on its edge). */
    private void drawLeaf(@NonNull Canvas canvas, @NonNull Picture<Bitmap> picture, float lifted) {
        Rect box = placeOf(picture);
        double angle = lifted * Math.PI / 2;
        double eye = EYE_DP * density;
        double nearer = eye / (eye - box.width() * Math.sin(angle));
        float width = (float) (box.width() * Math.cos(angle) * nearer);
        if (width < 1) return;
        float half = (float) (box.height() / 2.0 * nearer);
        boolean mirror = mirror();
        float spine = mirror ? box.right : box.left;
        float edge = mirror ? spine - width : spine + width;
        float far = mirror ? box.left : box.right;
        leaf.setPolyToPoly(
                new float[] {spine, box.top, far, box.top, far, box.bottom, spine, box.bottom}, 0,
                new float[] {spine, box.top, edge, box.exactCenterY() - half,
                        edge, box.exactCenterY() + half, spine, box.bottom}, 0, 4);
        canvas.save();
        canvas.concat(leaf);
        drawLayer(canvas, picture, 1 - .25f * lifted, 1);
        canvas.restore();
    }

    private void startFlat(@NonNull Picture<Bitmap> old, boolean forward) {
        leavingForward = forward;
        leavingFades = shown == null || !sameShape(old, shown);
        flat = ValueAnimator.ofFloat(0, 1);
        flat.setDuration(leavingFades ? FADE_MS : FLAT_MS);
        flat.setInterpolator(leavingFades ? null : SETTLE);
        flat.addUpdateListener(frame -> invalidate());
        flat.addListener(new AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(Animator ended) { if (flat == ended) endFlat(); }
        });
        flat.start();
    }

    private void endFlat() {
        ValueAnimator old = flat;
        flat = null;
        if (old != null) old.cancel();
        setLeaving(null);
    }

    /* -------------------------------------------------------------- zoom -- */

    private void setView(float newZoom, float x, float y) {
        zoom = newZoom;
        Rect box = shown == null ? new Rect() : placeOf(shown);
        panX = PdfReaderPaperMath.clampPan(x, box.width(), getWidth(), zoom);
        panY = PdfReaderPaperMath.clampPan(y, box.height(), getHeight() - covered, zoom);
        invalidate();
    }

    /** The page is whole again, at once. */
    private void stopZoom() {
        stopGlide();
        dropSharp();
        if (zoom != 1f || panX != 0 || panY != 0) setView(1, 0, 0);
    }

    private void stopGlide() {
        ValueAnimator old = glide;
        glide = null;
        if (old != null) old.cancel();
        scroller.forceFinished(true);
    }

    private void glideTo(float newZoom, float x, float y) {
        stopGlide();
        float fromZoom = zoom;
        float fromX = panX;
        float fromY = panY;
        setView(newZoom, x, y);
        float toX = panX;
        float toY = panY;
        if (motion()) {
            zoom = fromZoom;
            panX = fromX;
            panY = fromY;
            glide = ValueAnimator.ofFloat(0, 1);
            glide.setDuration(GLIDE_MS);
            glide.setInterpolator(SETTLE);
            glide.addUpdateListener(frame -> {
                float part = (float) frame.getAnimatedValue();
                zoom = part == 1 ? newZoom : fromZoom + (newZoom - fromZoom) * part;
                panX = fromX + (toX - fromX) * part;
                panY = fromY + (toY - fromY) * part;
                invalidate();
            });
            glide.addListener(new AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(Animator ended) {
                    if (glide != ended) return;
                    glide = null;
                    zoomRests();
                }
            });
            glide.start();
        } else {
            zoomRests();
        }
    }

    private void zoomRests() {
        if (zoom == 1f) dropSharp();
        else sharpenSoon();
    }

    private void sharpenSoon() {
        main.removeCallbacks(sharpen);
        main.postDelayed(sharpen, SHARP_AFTER_MS);
    }

    /** Draws the part of the zoomed page in sight at the screen's own resolution: never more than one screen. */
    private void sharpen() {
        Picture<Bitmap> page = shown;
        if (closed || page == null || zoom <= 1f || glide != null) return;
        Rect box = placeOf(page);
        Size whole = new Size(Math.round(box.width() * zoom), Math.round(box.height() * zoom));
        float left = middleX() + panX + (box.left - middleX()) * zoom;
        float top = middleY() + panY + (box.top - middleY()) * zoom;
        Rect part = new Rect((int) Math.floor(-left), (int) Math.floor(-top),
                (int) Math.ceil(getWidth() - left), (int) Math.ceil(getHeight() - top));
        if (!part.intersect(0, 0, whole.getWidth(), whole.getHeight())) return;
        int mine = ++sharpAsked;
        background.execute(() -> {
            if (mine != sharpAsked) return;
            Bitmap drawn = painter.paint(page.page, whole, part);
            if (drawn == null) return;
            arrivals.post(() -> {
                if (mine != sharpAsked || closed) {
                    drawn.recycle();
                    return;
                }
                Bitmap old = sharp;
                sharp = drawn;
                sharpPlace.set((float) part.left / whole.getWidth(), (float) part.top / whole.getHeight(),
                        (float) part.right / whole.getWidth(), (float) part.bottom / whole.getHeight());
                if (old != null) old.recycle();
                invalidate();
            });
        });
    }

    private void dropSharp() {
        main.removeCallbacks(sharpen);
        sharpAsked++;
        if (sharp == null) return;
        sharp.recycle();
        sharp = null;
        invalidate();
    }

    @Override
    public void computeScroll() {
        if (!scroller.computeScrollOffset()) return;
        setView(zoom, scroller.getCurrX(), scroller.getCurrY());
        if (scroller.isFinished()) sharpenSoon();
        else postInvalidateOnAnimation();
    }

    /* ------------------------------------------------------------- touch -- */

    @SuppressLint("ClickableViewAccessibility")
    @Override
    public boolean onTouchEvent(@NonNull MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
            downX = event.getX();
            downY = event.getY();
            stopGlide();
            moved = false;
            mayPull = zoom == 1f && total > 1 && !isSystemEdge(downX);
            if (speed == null) speed = VelocityTracker.obtain();
            speed.clear();
        }
        if (speed != null) speed.addMovement(event);
        pinch.onTouchEvent(event);
        taps.onTouchEvent(event);
        switch (action) {
            case MotionEvent.ACTION_POINTER_DOWN:
                // Two fingers zoom: the sheet falls back.
                mayPull = false;
                moved = true;
                letGo(-1);
                break;
            case MotionEvent.ACTION_MOVE:
                follow(event.getX(), event.getY());
                break;
            case MotionEvent.ACTION_UP:
                letGo(fingerSpeed());
                if (zoom > 1f && scroller.isFinished()) sharpenSoon();
                break;
            case MotionEvent.ACTION_CANCEL:
                letGo(-1);
                if (zoom > 1f) sharpenSoon();
                break;
            default:
                break;
        }
        return true;
    }

    /** A drag that starts at the side of the screen is the system's: it goes back. */
    private boolean isSystemEdge(float x) {
        WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(this);
        if (insets == null) return false;
        Insets gestures = insets.getInsets(WindowInsetsCompat.Type.systemGestures());
        int[] at = new int[2];
        getLocationInWindow(at);
        float across = at[0] + x;
        return across < gestures.left || across >= getRootView().getWidth() - gestures.right;
    }

    /** The finger's speed the way it pulls, in dp per ms. */
    private float fingerSpeed() {
        if (pulling < 0 || speed == null) return 0;
        speed.computeCurrentVelocity(1);
        return speed.getXVelocity() * pullWay / density;
    }

    private void follow(float x, float y) {
        float along = x - downX;
        float aside = Math.abs(y - downY);
        if (Math.max(Math.abs(along), aside) >= SLOP_DP * density) moved = true;
        if (mayPull && moved) {
            mayPull = false;
            if (Math.abs(along) > aside * 1.2f) takeHold(along < 0 ? -1 : 1, x);
        }
        pullTo = x;
        if (held != null && shown != null) {
            held.move((x - pullFrom) * pullWay / density, (y - placeOf(shown).top) / density);
        }
    }

    /** The finger takes hold of the sheet that its way turns, if there is one. */
    private void takeHold(int way, float x) {
        settleTap(true);
        if (shown == null || shown.page != asked) return;
        boolean forward = way < 0 != mirror();
        int page = asked + (forward ? 1 : -1);
        if (page < 0 || page >= total) return;
        pulling = page;
        pullWay = way;
        // From here, so nothing jumps by the distance it took to tell a pull from a tap.
        pullFrom = x;
        endFlat();
        Picture<Bitmap> next = pictures.at(page);
        PdfReaderPaper sheets = next == null ? null : paperTo(next);
        Picture<Bitmap> sheet = forward ? shown : next;
        // With nothing to hold, a swipe still turns the page, as a tap does.
        if (sheets == null || !sheets.has(sheet, marksOn(sheet.page))) return;
        endSheets();
        setUnder(next);
        held = sheets.pull(sheet, forward, mirror(), placeOf(sheet), covers(forward));
    }

    private void letGo(float fingerSpeed) {
        int page = pulling;
        PdfReaderPaper.Held sheet = held;
        pulling = -1;
        held = null;
        if (page < 0) return;
        if (sheet == null) {
            if (PdfReaderPaperMath.swipes(fingerSpeed, (pullTo - pullFrom) * pullWay / density)) turnTo(page);
            return;
        }
        Picture<Bitmap> next = under;
        if (!sheet.release(fingerSpeed) || next == null) return;
        askFor(page);
        setShown(next);
        pageShown();
    }

    /** What a tap here asks for: the page before (-1), the next one (1), or neither (0). A zoomed page is moved, not turned. */
    private int stepAt(@NonNull MotionEvent tap) {
        return zoom != 1f || total < 2 ? 0 : PdfReaderPaperMath.stepForTap(tap.getX() / getWidth(), mirror());
    }

    /** A tap at the side turns the page once it is known to have met no link. */
    private void tapSide(@NonNull MotionEvent tap, int step) {
        // The tap before this one waits no longer.
        settleTap(true);
        if (asked + step < 0 || asked + step >= total) {
            // No page that way: it is a tap like any other, but for the one too many while leafing.
            if (SystemClock.uptimeMillis() - turnedAt > LEAFING_MS) host.onTap(pointAt(tap), false);
            return;
        }
        tapped = asked + step;
        main.postDelayed(turnTapped, LINK_WAIT_MS);
        host.onTap(pointAt(tap), true);
    }

    /**
     * Ends the wait of a tap at the side: the page turns, or the tap was a link's. False when
     * there is none waiting, as when the answer came too late.
     */
    boolean settleTap(boolean turn) {
        if (tapped < 0) return false;
        int page = tapped;
        tapped = -1;
        main.removeCallbacks(turnTapped);
        if (turn) turnTo(page);
        return true;
    }

    /** The point of the page under a finger, or null beside it. */
    @Nullable
    private PdfPoint pointAt(@NonNull MotionEvent tap) {
        if (shown == null || shown.page != asked) return null;
        Rect box = placeOf(shown);
        float x = middleX() + (tap.getX() - middleX() - panX) / zoom;
        float y = middleY() + (tap.getY() - middleY() - panY) / zoom;
        if (!box.contains((int) x, (int) y)) return null;
        return new PdfPoint(shown.page, new PointF((x - box.left) / box.width() * shown.pageWidth,
                (y - box.top) / box.height() * shown.pageHeight));
    }

    private final class Taps extends GestureDetector.SimpleOnGestureListener {
        @Override
        public boolean onDown(@NonNull MotionEvent down) { return true; }

        @Override
        public boolean onSingleTapUp(@NonNull MotionEvent tap) {
            int step = stepAt(tap);
            sideTap = step != 0;
            if (sideTap) tapSide(tap, step);
            return true;
        }

        /** The middle waits to see whether a second tap follows. */
        @Override
        public boolean onSingleTapConfirmed(@NonNull MotionEvent tap) {
            if (!sideTap) host.onTap(pointAt(tap), false);
            return true;
        }

        @Override
        public boolean onDoubleTap(@NonNull MotionEvent tap) {
            sideTap = stepAt(tap) != 0;
            if (sideTap || shown == null || shown.page != asked) return true;
            mayPull = false;
            endMoves();
            if (zoom > 1f) {
                glideTo(1, 0, 0);
            } else {
                glideTo(DOUBLE_TAP_ZOOM,
                        PdfReaderPaperMath.panForZoom(0, tap.getX() - middleX(), 1, DOUBLE_TAP_ZOOM),
                        PdfReaderPaperMath.panForZoom(0, tap.getY() - middleY(), 1, DOUBLE_TAP_ZOOM));
            }
            return true;
        }

        /** Quick taps at the side come in pairs, and each turns a page. */
        @Override
        public boolean onDoubleTapEvent(@NonNull MotionEvent event) {
            if (event.getActionMasked() == MotionEvent.ACTION_UP && sideTap && !moved) {
                int step = stepAt(event);
                if (step != 0) tapSide(event, step);
            }
            return true;
        }

        @Override
        public boolean onScroll(@Nullable MotionEvent from, @NonNull MotionEvent to, float byX, float byY) {
            if (zoom > 1f && to.getPointerCount() == 1) setView(zoom, panX - byX, panY - byY);
            return true;
        }

        @Override
        public boolean onFling(@Nullable MotionEvent from, @NonNull MotionEvent to, float speedX, float speedY) {
            if (zoom <= 1f || shown == null) return true;
            Rect box = placeOf(shown);
            int mostX = Math.round(Math.max(0, (box.width() * zoom - getWidth()) / 2));
            int mostY = Math.round(Math.max(0, (box.height() * zoom - getHeight() + covered) / 2));
            scroller.fling(Math.round(panX), Math.round(panY), Math.round(speedX), Math.round(speedY),
                    -mostX, mostX, -mostY, mostY);
            postInvalidateOnAnimation();
            return true;
        }
    }

    private final class Pinch extends ScaleGestureDetector.SimpleOnScaleGestureListener {
        @Override
        public boolean onScaleBegin(@NonNull ScaleGestureDetector fingers) {
            if (shown == null || shown.page != asked) return false;
            endMoves();
            stopGlide();
            focusX = fingers.getFocusX();
            focusY = fingers.getFocusY();
            return true;
        }

        @Override
        public boolean onScale(@NonNull ScaleGestureDetector fingers) {
            float next = PdfReaderPaperMath.clampZoom(zoom * fingers.getScaleFactor());
            float x = panX + fingers.getFocusX() - focusX;
            float y = panY + fingers.getFocusY() - focusY;
            focusX = fingers.getFocusX();
            focusY = fingers.getFocusY();
            setView(next, PdfReaderPaperMath.panForZoom(x, focusX - middleX(), zoom, next),
                    PdfReaderPaperMath.panForZoom(y, focusY - middleY(), zoom, next));
            return true;
        }

        @Override
        public void onScaleEnd(@NonNull ScaleGestureDetector fingers) {
            if (zoom < NEARLY_WHOLE) glideTo(1, 0, 0);
            else sharpenSoon();
        }
    }

    /* ------------------------------------------------- keys and screen readers -- */

    /** Turns to the page a key asks for. False when it asks for none. */
    boolean turnByKey(int key) {
        int page = PdfReaderPaperMath.pageForKey(key, asked, total, mirror());
        if (page < 0) return false;
        turnTo(page);
        return true;
    }

    @Override
    public void onInitializeAccessibilityNodeInfo(@NonNull AccessibilityNodeInfo info) {
        super.onInitializeAccessibilityNodeInfo(info);
        if (pageText != null && !pageText.isEmpty()) info.setContentDescription(label() + "\n" + pageText);
        info.setScrollable(total > 1);
        if (asked + 1 < total) info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_FORWARD);
        if (asked > 0) info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_BACKWARD);
    }

    @Override
    public boolean performAccessibilityAction(int action, @Nullable Bundle arguments) {
        int step = action == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD ? 1
                : action == AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD ? -1 : 0;
        if (step == 0) return super.performAccessibilityAction(action, arguments);
        if (asked + step < 0 || asked + step >= total) return false;
        turnTo(asked + step);
        return true;
    }

    /** Looks the web link at this point up in the document and hands it over. */
    void openWebLink(@NonNull PdfPoint point, @NonNull Consumer<Uri> open) {
        if (closed) return;
        background.execute(() -> {
            Uri link = painter.webLinkAt(point);
            if (link != null) main.post(() -> open.accept(link));
        });
    }

    /** Fetches the page's words, only while a screen reader is there to say them. */
    private void readPage() {
        AccessibilityManager readers = getContext().getSystemService(AccessibilityManager.class);
        if (readers == null || !readers.isTouchExplorationEnabled() || pageText != null) return;
        int page = asked;
        background.execute(() -> {
            String text = painter.textOf(page);
            main.post(() -> { if (page == asked && !closed) pageText = text; });
        });
    }
}
