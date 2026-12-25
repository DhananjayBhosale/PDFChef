package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import android.view.KeyEvent;

/**
 * The arithmetic of a page that turns like a sheet of paper, and of what a tap, a key or two
 * fingers ask for. The same numbers as components/UI/pageCurl.ts, components/UI/pageSteps.ts and
 * services/pdfZoomGesture.ts, so the paper moves the same everywhere: change them together.
 *
 * Lengths may be in any unit, but one call uses one unit. Speeds are in dp per ms.
 */
final class PdfReaderPaperMath {
    /** How far the fold leans, in radians: the sheet is picked up by a corner. */
    static final double TILT = 0.2;
    /** The roundness of the fold, as a share of the page's width. */
    static final double RADIUS = 0.115;
    /** From here the part of the sheet that lies beside the page fades. */
    static final double FADE_FROM = 0.72;

    /** The first 38% of the time lifts the sheet through 40% of its way; both parts meet at one speed. */
    private static final double PICKED = 0.38;
    private static final double LAID = 0.6;
    private static final double PICK = 1.5;
    private static final double SETTLE = (PICK * (1 - LAID) * (1 - PICKED)) / (LAID * PICKED);

    /** How briskly a sheet that was let go finds its place, per ms. */
    private static final double SPRING = 0.0115;

    /** The outer share of the frame, on each side, where a tap turns the page. */
    static final double EDGE = 0.25;

    static final float MIN_ZOOM = 1f;
    static final float MAX_ZOOM = 5f;

    private PdfReaderPaperMath() { }

    /** Where the sheet rolls over. */
    static final class Fold {
        /** Unit vector across the fold, towards the corner that is lifted. */
        final double x;
        final double y;
        /** Where the sheet leaves the stack, measured along that vector from the page's top corner. */
        final double lift;
        final double radius;
        /** How much of the sheet, measured the same way, is past that line. */
        final double over;

        private Fold(double x, double y, double lift, double radius, double over) {
            this.x = x;
            this.y = y;
            this.lift = lift;
            this.radius = radius;
            this.over = over;
        }
    }

    /**
     * The fold at {@code t}: 0 is a sheet lying flat, 1 one that has left the page. It starts as a
     * leaning fold at one corner (1 the bottom one, -1 the top one) and ends parallel to the side.
     */
    static Fold foldAt(double t, double width, double height, double corner) {
        double angle = TILT * corner * (1 - t);
        double x = Math.cos(angle);
        double y = Math.sin(angle);
        double radius = width * RADIUS * (0.6 + 0.4 * Math.sin(Math.PI * clamp(t, 0, 1)));
        double far = width * x + Math.max(0, height * y);
        double near = Math.min(0, height * y) - radius * 1.2;
        double lift = far + (near - far) * t;
        return new Fold(x, y, lift, radius, far - lift);
    }

    /** How far the sheet's free edge has come across the page at {@code t}, at the height {@code y}. */
    static double edgeAt(double t, double width, double height, double corner, double y) {
        Fold fold = foldAt(t, width, height, corner);
        double past = width * fold.x + y * fold.y - fold.lift;
        if (past <= 0) return 0;
        // Still on its way round the fold, or over it and flat again.
        double across = past < Math.PI * fold.radius
                ? past - fold.radius * Math.sin(past / fold.radius)
                : 2 * past - Math.PI * fold.radius;
        return across * fold.x;
    }

    /** Which corner a finger at the height {@code y} lifts: 1 the bottom one, -1 the top one, 0 neither. */
    static double cornerAt(double y, double height) {
        return clamp((y - height / 2) / (height * 0.4), -1, 1);
    }

    /**
     * How far through the turn a finger at the height {@code y} has pulled the sheet. Forward it
     * holds the free edge; back, it holds the fold.
     */
    static double pullTo(double travel, double y, double width, double height, boolean forward) {
        if (!forward) {
            return Math.max(0, 1 - (Math.max(0, travel) * 1.3) / (width * (1 + 1.2 * RADIUS)));
        }
        if (travel <= 0) return 0;
        double at = clamp(y, 0, height);
        double low = 0;
        double high = 1;
        for (int look = 0; look < 14; look++) {
            double t = (low + high) / 2;
            if (edgeAt(t, width, height, cornerAt(at, height), at) < travel) low = t;
            else high = t;
        }
        return high;
    }

    /** Eases like a hand: quick to pick up, so a tap is answered at once, and slow to lay down. */
    static double ease(double x) {
        return x < PICKED
                ? (1 - LAID) * Math.pow(x / PICKED, PICK)
                : 1 - LAID * Math.pow((1 - x) / (1 - PICKED), SETTLE);
    }

    /** How much of the part beside the page is still seen. */
    static double fadeAt(double t) {
        return t < FADE_FROM ? 1 : 1 - Math.pow((t - FADE_FROM) / (1 - FADE_FROM), 2);
    }

    /** Whether a sheet let go at this speed (dp per ms, its way) turns; otherwise it falls back. */
    static boolean turns(double speed, double travel, double width) {
        return speed > 0.3 || (speed > -0.15 && travel > width * 0.32);
    }

    /** Whether a swipe turns the page where there is no sheet to hold. */
    static boolean swipes(double speed, double travel) {
        return speed > 0.3 || (speed > -0.1 && travel > 60);
    }

    /** A critically damped spring that takes over at the finger's own speed, so nothing jumps. */
    static final class Spring {
        private final double to;
        private double velocity;
        double t;

        Spring(double t, double velocity, double to) {
            this.t = t;
            this.velocity = velocity;
            this.to = to;
        }

        /** Moves on by this many ms; true once it has arrived. */
        boolean step(double ms) {
            for (double left = ms; left > 0; left -= 4) {
                double part = Math.min(4, left);
                velocity += (SPRING * SPRING * (to - t) - 2 * SPRING * velocity) * part;
                t = clamp(t + velocity * part, 0, 1);
            }
            return Math.abs(t - to) < 0.004;
        }
    }

    /** The spring for a sheet the finger lets go of; sizes in dp, {@code speed} in dp per ms. */
    static Spring release(double travel, double y, double width, double height, boolean forward, double speed) {
        double t = pullTo(travel, y, width, height, forward);
        double velocity = ((pullTo(travel + 4, y, width, height, forward) - t) / 4) * speed;
        return new Spring(t, velocity, turns(speed, travel, width) == forward ? 1 : 0);
    }

    /** The page a tap at {@code x}, a share of the width, asks for: before (-1), next (1) or none (0). */
    static int stepForTap(double x, boolean rightToLeft) {
        if (x > EDGE && x < 1 - EDGE) return 0;
        return (x >= 1 - EDGE) != rightToLeft ? 1 : -1;
    }

    /** The page a key asks for (from 0), or -1 when it asks for none. The arrows go the way the pages run. */
    static int pageForKey(int key, int page, int total, boolean rightToLeft) {
        int last = Math.max(0, total - 1);
        int asked;
        switch (key) {
            case KeyEvent.KEYCODE_DPAD_LEFT: asked = page + (rightToLeft ? 1 : -1); break;
            case KeyEvent.KEYCODE_DPAD_RIGHT: asked = page + (rightToLeft ? -1 : 1); break;
            case KeyEvent.KEYCODE_PAGE_UP: asked = page - 1; break;
            case KeyEvent.KEYCODE_PAGE_DOWN:
            case KeyEvent.KEYCODE_SPACE: asked = page + 1; break;
            case KeyEvent.KEYCODE_MOVE_HOME: asked = 0; break;
            case KeyEvent.KEYCODE_MOVE_END: asked = last; break;
            default: return -1;
        }
        asked = Math.min(last, Math.max(0, asked));
        return asked == page ? -1 : asked;
    }

    /** Keeps a zoomed page over its frame on one axis; centred where it is no larger than the frame. */
    static float clampPan(float pan, float page, float frame, float zoom) {
        float most = Math.max(0, (page * zoom - frame) / 2);
        return Math.min(most, Math.max(-most, pan));
    }

    /**
     * The pan that keeps the point under the fingers where it is while the zoom changes.
     * {@code pointer} is measured from the frame's centre.
     */
    static float panForZoom(float pan, float pointer, float before, float after) {
        if (before <= 0 || before == after) return pan;
        return pointer - after / before * (pointer - pan);
    }

    static float clampZoom(float zoom) {
        return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
    }

    /** The size of a page seen whole in a room, in whole pixels: {width, height}. */
    static int[] fit(int pageWidth, int pageHeight, int roomWidth, int roomHeight) {
        if (pageWidth <= 0 || pageHeight <= 0 || roomWidth <= 0 || roomHeight <= 0) return new int[] {0, 0};
        double scale = Math.min((double) roomWidth / pageWidth, (double) roomHeight / pageHeight);
        return new int[] {
                Math.max(1, (int) Math.floor(pageWidth * scale + 1e-6)),
                Math.max(1, (int) Math.floor(pageHeight * scale + 1e-6))
        };
    }

    /** A turn between pages of another shape would not cover the page under it; those fade. */
    static boolean sameShape(double widthA, double heightA, double widthB, double heightB) {
        return Math.abs((widthA / heightA) / (widthB / heightB) - 1) < 0.02;
    }

    private static double clamp(double value, double low, double high) {
        return Math.min(high, Math.max(low, value));
    }
}
