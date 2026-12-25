package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.graphics.SurfaceTexture;
import android.os.Handler;
import android.os.Looper;
import android.view.Choreographer;
import android.view.TextureView;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.function.Consumer;
import java.util.function.Predicate;

/**
 * Sheets of paper turning over the page: what components/UI/pageCurl.ts is to the web reader. This
 * class keeps the sheets and their movement, on the main thread; {@link PdfReaderPaperDrawer}
 * draws them, on its own.
 *
 * The sheets lie in a TextureView. It is part of the ordinary view tree, so it is see-through
 * without a hole in the window, stays under the reader's messages, and a new frame of it appears
 * together with the page drawn under it. A GLSurfaceView is a surface of its own: above the window
 * it covers the messages, below it it needs a hole, and both can flash black as they come and go.
 */
final class PdfReaderPaper implements TextureView.SurfaceTextureListener, Choreographer.FrameCallback {
    interface Host {
        /** Sheets can be drawn from now on: pages may be prepared. */
        void onPaperReady();

        /** Every sheet is where it was going. The page under them must lie there with this frame. */
        void onSheetsDown();
    }

    /** At most this many sheets in the air: a person holding the arrow gets the pages, not a blizzard. */
    private static final int MOST_SHEETS = 3;
    /** Frames slower than this, on average, in two turns one after the other: this phone turns its pages flat from then on. */
    private static final double SLOW_FRAME_MS = 45;
    static int slowTurns;

    /** A page's picture on the graphics chip. */
    private static final class Texture {
        final int name;
        /** The search marks printed on it. */
        final PdfReaderPageMarks marks;
        boolean ready;
        final ArrayList<Runnable> waiting = new ArrayList<>();

        Texture(int name, PdfReaderPageMarks marks) {
            this.name = name;
            this.marks = marks;
        }
    }

    private static final class Sheet {
        final Texture texture;
        final boolean forward;
        final boolean mirror;
        final Rect box;
        double corner = 1;
        /** How far through the turn it is. */
        double t;
        /** For a sheet that turns by itself: its share of the turn per ms, and of the time gone. */
        double rate;
        private double time;
        /** For a sheet that was let go. Neither while a finger has it. */
        @Nullable PdfReaderPaperMath.Spring spring;
        boolean down;

        Sheet(Texture texture, boolean forward, boolean mirror, Rect box) {
            this.texture = texture;
            this.forward = forward;
            this.mirror = mirror;
            this.box = box;
            this.t = forward ? 0 : 1;
        }

        boolean moves() { return !down && (rate > 0 || spring != null); }

        void step(double ms) {
            if (spring != null) {
                down = spring.step(ms);
                t = spring.t;
                return;
            }
            time = Math.min(1, time + ms * rate);
            t = forward ? PdfReaderPaperMath.ease(time) : 1 - PdfReaderPaperMath.ease(time);
            down = time >= 1;
        }
    }

    /** A sheet in the person's fingers. */
    final class Held {
        private final Sheet sheet;
        private final double width;
        private final double height;
        private double travel;
        private double y;

        private Held(Sheet sheet) {
            this.sheet = sheet;
            width = sheet.box.width() / density;
            height = sheet.box.height() / density;
            y = height / 2;
        }

        /** How far the finger has pulled the sheet its way, and how far down the page it is, in dp. */
        void move(double newTravel, double newY) {
            travel = newTravel;
            y = newY;
            sheet.t = PdfReaderPaperMath.pullTo(travel, y, width, height, sheet.forward);
            sheet.corner = PdfReaderPaperMath.cornerAt(y, height);
            draw();
        }

        /** Lets go at the finger's speed, in dp per ms, its way. True when the page turns. */
        boolean release(double speed) {
            sheet.spring = PdfReaderPaperMath.release(travel, y, width, height, sheet.forward, speed);
            last = System.nanoTime();
            wake();
            return PdfReaderPaperMath.turns(speed, travel, width);
        }
    }

    final TextureView view;
    private final Host host;
    private final PdfReaderPagePictures<Bitmap> pictures;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final float density;
    /** Null while there is no surface to draw on. */
    @Nullable private PdfReaderPaperDrawer drawer;
    /** It could not draw: pages turn flat. */
    private boolean dead;
    private final Map<PdfReaderPagePictures.Picture<Bitmap>, Texture> textures = new IdentityHashMap<>();
    /** Replaced or let go while a sheet in the air still shows them. */
    private final ArrayList<Texture> orphans = new ArrayList<>();
    private int lastName;
    private final ArrayList<Sheet> sheets = new ArrayList<>();
    /** What waits for the frame in which the newest sheet lies over the page. */
    private final ArrayList<Runnable> covering = new ArrayList<>();
    private boolean drawing;
    private boolean drawAgain;
    private boolean frameAsked;
    private long last;
    private int frames;
    private double framesMs;

    PdfReaderPaper(@NonNull Context context, @NonNull PdfReaderPagePictures<Bitmap> pictures, @NonNull Host host) {
        this.host = host;
        this.pictures = pictures;
        density = context.getResources().getDisplayMetrics().density;
        view = new TextureView(context);
        view.setOpaque(false);
        view.setSurfaceTextureListener(this);
    }

    /** It cannot draw paper, or not at a speed worth looking at. */
    boolean isUseless() { return dead || (slowTurns >= 2 && sheets.isEmpty()); }

    boolean isTurning() { return !sheets.isEmpty(); }

    /* ----------------------------------------------------------- surface -- */

    @Override
    public void onSurfaceTextureAvailable(@NonNull SurfaceTexture surface, int width, int height) {
        if (dead) return;
        PdfReaderPaperDrawer opened = new PdfReaderPaperDrawer(surface, Math.min(3f, density));
        drawer = opened;
        opened.open(works -> main.post(() -> {
            if (drawer != opened) return;
            if (works) host.onPaperReady();
            else fail();
        }));
    }

    @Override
    public void onSurfaceTextureSizeChanged(@NonNull SurfaceTexture surface, int width, int height) {
        // An empty frame takes the buffer of the old size away, before a sheet is drawn in it.
        draw();
    }

    /** The view left the window: everything on the graphics chip goes with it. */
    @Override
    public boolean onSurfaceTextureDestroyed(@NonNull SurfaceTexture surface) {
        PdfReaderPaperDrawer closing = drawer;
        forgetDrawer();
        if (closing == null) return true;
        // It may be in the middle of a frame, so it releases the surface itself afterwards.
        closing.close();
        return false;
    }

    @Override
    public void onSurfaceTextureUpdated(@NonNull SurfaceTexture surface) { }

    private void fail() {
        dead = true;
        PdfReaderPaperDrawer closing = drawer;
        forgetDrawer();
        if (closing != null) closing.stop();
    }

    private void forgetDrawer() {
        drawer = null;
        drawing = false;
        drawAgain = false;
        ArrayList<Runnable> waiting = new ArrayList<>();
        for (Texture texture : textures.values()) waiting.addAll(texture.waiting);
        textures.clear();
        orphans.clear();
        covering.clear();
        if (!sheets.isEmpty()) {
            sheets.clear();
            host.onSheetsDown();
        }
        waiting.forEach(Runnable::run);
    }

    /* ------------------------------------------------------------- pages -- */

    boolean has(@NonNull PdfReaderPagePictures.Picture<Bitmap> picture, @NonNull PdfReaderPageMarks marks) {
        Texture texture = textures.get(picture);
        return texture != null && texture.ready && texture.marks.equals(marks);
    }

    /** Hands the graphics chip a page's picture. {@code then} runs once it is there, or never will be. */
    void prepare(@NonNull PdfReaderPagePictures.Picture<Bitmap> picture, @NonNull PdfReaderPageMarks marks,
            @Nullable Runnable then) {
        PdfReaderPaperDrawer to = drawer;
        Texture made = textures.get(picture);
        if (to == null || isUseless() || (made != null && made.ready && made.marks.equals(marks))) {
            if (then != null) then.run();
            return;
        }
        if (made == null || !made.marks.equals(marks)) {
            if (made != null) letGo(made);
            made = new Texture(++lastName, marks);
            textures.put(picture, made);
            Texture texture = made;
            pictures.hold(picture);
            to.load(texture.name, picture.image, marks, picture.pageWidth, works -> main.post(() -> {
                pictures.release(picture);
                if (drawer != to) return;
                texture.ready = works;
                ArrayList<Runnable> waiting = new ArrayList<>(texture.waiting);
                texture.waiting.clear();
                waiting.forEach(Runnable::run);
            }));
        }
        if (then != null) made.waiting.add(then);
    }

    /** Only these pages may turn next. */
    void keep(@NonNull Predicate<PdfReaderPagePictures.Picture<Bitmap>> near) {
        for (Iterator<Map.Entry<PdfReaderPagePictures.Picture<Bitmap>, Texture>> all =
                textures.entrySet().iterator(); all.hasNext();) {
            Map.Entry<PdfReaderPagePictures.Picture<Bitmap>, Texture> entry = all.next();
            if (near.test(entry.getKey())) continue;
            // Read before the removal: this map's entries are gone after it.
            Texture texture = entry.getValue();
            all.remove();
            letGo(texture);
        }
    }

    private void letGo(@NonNull Texture texture) {
        orphans.add(texture);
        sweep();
    }

    /** Pictures let go leave the graphics chip once no sheet in the air shows them. */
    private void sweep() {
        orphans.removeIf(texture -> {
            for (Sheet sheet : sheets) if (sheet.texture == texture) return false;
            if (drawer != null) drawer.drop(texture.name);
            return true;
        });
    }

    /* ------------------------------------------------------------ sheets -- */

    /** Sheets in the air that do not go this way by themselves are down at once. */
    void makeWay(boolean forward) {
        for (Sheet sheet : sheets) {
            if (sheet.forward == forward && sheet.rate > 0) continue;
            finish();
            return;
        }
    }

    /**
     * Turns the sheet by itself, after {@link #makeWay}. Sheets already in the air go on, at this
     * pace or faster, so none is overtaken. {@code covered} runs with the first frame that shows it.
     */
    void turn(@NonNull PdfReaderPagePictures.Picture<Bitmap> picture, boolean forward, boolean mirror,
            @NonNull Rect box, double ms, @NonNull Runnable covered) {
        while (sheets.size() >= MOST_SHEETS) sheets.remove(0);
        for (Sheet sheet : sheets) sheet.rate = Math.max(sheet.rate, 1 / ms);
        Sheet sheet = add(picture, forward, mirror, box, covered);
        sheet.rate = 1 / ms;
        draw();
    }

    /** The finger has the sheet. */
    @NonNull
    Held pull(@NonNull PdfReaderPagePictures.Picture<Bitmap> picture, boolean forward, boolean mirror,
            @NonNull Rect box, @NonNull Runnable covered) {
        finish();
        Held held = new Held(add(picture, forward, mirror, box, covered));
        draw();
        return held;
    }

    private Sheet add(PdfReaderPagePictures.Picture<Bitmap> picture, boolean forward, boolean mirror, Rect box,
            Runnable covered) {
        Sheet sheet = new Sheet(textures.get(picture), forward, mirror, box);
        sheets.add(sheet);
        covering.add(covered);
        if (last == 0) last = System.nanoTime();
        return sheet;
    }

    /** Every sheet is where it was going, now. */
    void finish() {
        if (sheets.isEmpty()) return;
        sheets.clear();
        sweep();
        land();
        draw();
    }

    private void land() {
        last = 0;
        covering.clear();
        host.onSheetsDown();
    }

    private boolean isMoving() {
        for (Sheet sheet : sheets) if (sheet.moves()) return true;
        return false;
    }

    private void wake() {
        if (frameAsked) return;
        frameAsked = true;
        Choreographer.getInstance().postFrameCallback(this);
    }

    @Override
    public void doFrame(long now) {
        frameAsked = false;
        if (drawer == null || !isMoving()) return;
        // By the clock, so a turn takes its time and no longer where frames are slow; only a long
        // pause is not caught up with.
        double passed = last == 0 ? 0 : Math.max(0, (now - last) / 1e6);
        if (passed > 0) {
            frames++;
            framesMs += passed;
        }
        last = Math.max(last, now);
        for (Sheet sheet : sheets) if (sheet.moves()) sheet.step(Math.min(100, passed));
        // A page that came back lies there until the ones above it are down too.
        ArrayList<Sheet> still = new ArrayList<>(sheets);
        still.removeIf(sheet -> sheet.down);
        if (still.isEmpty() || still.get(0).forward) {
            sheets.clear();
            sheets.addAll(still);
            sweep();
        }
        if (sheets.isEmpty()) {
            judge();
            land();
        }
        draw();
    }

    private void judge() {
        if (frames >= 4) slowTurns = framesMs / frames > SLOW_FRAME_MS ? slowTurns + 1 : 0;
        frames = 0;
        framesMs = 0;
    }

    /** One frame at a time: the next one waits for the drawer, so a finger never runs ahead of the picture. */
    private void draw() {
        PdfReaderPaperDrawer to = drawer;
        if (to == null) return;
        if (drawing) {
            drawAgain = true;
            return;
        }
        drawing = true;
        ArrayList<Runnable> covered = new ArrayList<>(covering);
        covering.clear();
        PdfReaderPaperDrawer.Layer[] layers = new PdfReaderPaperDrawer.Layer[sheets.size()];
        for (int index = 0; index < layers.length; index++) {
            // Going forward the page left first lies on top; going back, the page that came last does.
            Sheet sheet = sheets.get(sheets.get(0).forward ? layers.length - 1 - index : index);
            layers[index] = new PdfReaderPaperDrawer.Layer(sheet.texture.name, sheet.box, sheet.mirror,
                    PdfReaderPaperMath.foldAt(sheet.t, sheet.box.width(), sheet.box.height(), sheet.corner),
                    PdfReaderPaperMath.fadeAt(sheet.t));
        }
        Consumer<Boolean> done = works -> main.post(() -> {
            if (drawer != to) return;
            drawing = false;
            if (!works) {
                fail();
                return;
            }
            // The view tree draws the new frame of the sheets and what these change together.
            if (!sheets.isEmpty()) covered.forEach(Runnable::run);
            if (drawAgain) {
                drawAgain = false;
                draw();
            }
            if (isMoving()) wake();
        });
        to.draw(view.getWidth(), view.getHeight(), layers, done);
    }

    /** Ends everything. The TextureView gives its surface back when it leaves the window. */
    void close() {
        dead = true;
        Choreographer.getInstance().removeFrameCallback(this);
        PdfReaderPaperDrawer closing = drawer;
        sheets.clear();
        forgetDrawer();
        if (closing != null) closing.stop();
    }
}
