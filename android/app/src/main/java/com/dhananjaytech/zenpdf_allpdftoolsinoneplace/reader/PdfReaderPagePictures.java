package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.Executor;

/**
 * Pictures of whole pages, drawn away from the main thread: the page being read and its two
 * neighbours, so the next turn finds its page ready. Any other picture is given back at once, or
 * as soon as the screen lets go of it. Main thread only, but for {@link Painter#paint}.
 */
final class PdfReaderPagePictures<B> {
    interface Painter<B> {
        /** Draws a page whole for a room of this size, in the background. Null when it was stopped. */
        @Nullable Picture<B> paint(int page, @NonNull Room room);

        void discard(@NonNull B image);
    }

    interface Listener<B> {
        void onPicture(@NonNull Picture<B> picture);
    }

    /** The space, in pixels, a page is fitted into. */
    static final class Room {
        final int width;
        final int height;

        Room(int width, int height) {
            this.width = width;
            this.height = height;
        }

        boolean isEmpty() { return width <= 0 || height <= 0; }

        @Override public boolean equals(Object other) {
            return other instanceof Room && ((Room) other).width == width && ((Room) other).height == height;
        }

        @Override public int hashCode() { return 31 * width + height; }
    }

    static final class Picture<B> {
        final int page;
        final Room room;
        final B image;
        /** The page's own size, in points, turned and cropped as it is shown. */
        final int pageWidth;
        final int pageHeight;
        /** The places that show or read it now. */
        private int holds;
        private boolean dropped;

        Picture(int page, @NonNull Room room, @NonNull B image, int pageWidth, int pageHeight) {
            this.page = page;
            this.room = room;
            this.image = image;
            this.pageWidth = pageWidth;
            this.pageHeight = pageHeight;
        }
    }

    /** What is worth drawing now; read by the background thread before each page. */
    private static final class Wanted {
        final int page;
        final int around;
        final Room room;

        Wanted(int page, int around, Room room) {
            this.page = page;
            this.around = around;
            this.room = room;
        }

        boolean has(int other, Room otherRoom) {
            return Math.abs(other - page) <= around && room.equals(otherRoom);
        }
    }

    private final Painter<B> painter;
    private final Executor background;
    private final Executor main;
    private final Listener<B> listener;
    private final Map<Integer, Picture<B>> held = new HashMap<>();
    /** The pages being drawn or waiting for it, each with the room it is drawn for. */
    private final Map<Integer, Room> drawing = new HashMap<>();
    /** Null before the first page and after closing. */
    @Nullable private volatile Wanted wanted;

    PdfReaderPagePictures(@NonNull Painter<B> painter, @NonNull Executor background, @NonNull Executor main,
            @NonNull Listener<B> listener) {
        this.painter = painter;
        this.background = background;
        this.main = main;
        this.listener = listener;
    }

    /** The page being read now. Pictures of pages more than {@code around} away are let go. */
    void around(int page, int around, @NonNull Room room) {
        wanted = new Wanted(page, around, room);
        for (Iterator<Picture<B>> all = held.values().iterator(); all.hasNext();) {
            Picture<B> picture = all.next();
            if (Math.abs(picture.page - page) <= around) continue;
            all.remove();
            drop(picture);
        }
    }

    /** The page's picture, or null. After the room has changed it may still be one of the old size. */
    @Nullable
    Picture<B> at(int page) { return held.get(page); }

    /** Draws the page, unless its picture is there already or on its way. */
    void draw(int page) {
        Wanted now = wanted;
        if (now == null || now.room.isEmpty() || !now.has(page, now.room)) return;
        Picture<B> ready = held.get(page);
        if ((ready != null && ready.room.equals(now.room)) || now.room.equals(drawing.get(page))) return;
        Room room = now.room;
        drawing.put(page, room);
        background.execute(() -> {
            boolean worth = isWanted(page, room);
            Picture<B> picture = worth ? painter.paint(page, room) : null;
            main.execute(() -> arrived(page, room, picture, worth));
        });
    }

    private void arrived(int page, @NonNull Room room, @Nullable Picture<B> picture, boolean tried) {
        if (room.equals(drawing.get(page))) drawing.remove(page);
        if (picture == null) {
            // Left before its turn came, and back again since.
            if (!tried && isWanted(page, room)) draw(page);
            return;
        }
        if (!isWanted(page, room)) {
            painter.discard(picture.image);
            return;
        }
        Picture<B> old = held.put(page, picture);
        listener.onPicture(picture);
        if (old != null) drop(old);
    }

    private boolean isWanted(int page, @NonNull Room room) {
        Wanted now = wanted;
        return now != null && now.has(page, room);
    }

    /** The picture is on the screen, or being read: it stays usable until it is released. */
    void hold(@NonNull Picture<B> picture) { picture.holds++; }

    void release(@NonNull Picture<B> picture) {
        picture.holds--;
        if (picture.dropped && picture.holds == 0) painter.discard(picture.image);
    }

    private void drop(@NonNull Picture<B> picture) {
        picture.dropped = true;
        if (picture.holds == 0) painter.discard(picture.image);
    }

    void close() {
        wanted = null;
        drawing.clear();
        for (Picture<B> picture : held.values()) drop(picture);
        held.clear();
    }

    int count() { return held.size(); }
}
