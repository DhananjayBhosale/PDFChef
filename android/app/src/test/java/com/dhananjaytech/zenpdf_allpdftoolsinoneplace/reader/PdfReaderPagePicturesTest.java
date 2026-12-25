package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader.PdfReaderPagePictures.Picture;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader.PdfReaderPagePictures.Room;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import org.junit.Before;
import org.junit.Test;

/** Which page pictures are drawn, kept and given back. An image is a word here: "page/room". */
public final class PdfReaderPagePicturesTest {
    private static final Room TALL = new Room(300, 600);
    private static final Room WIDE = new Room(600, 300);

    private final ArrayDeque<Runnable> background = new ArrayDeque<>();
    private final ArrayDeque<Runnable> main = new ArrayDeque<>();
    private final List<String> drawn = new ArrayList<>();
    private final List<String> givenBack = new ArrayList<>();
    private final List<Integer> arrived = new ArrayList<>();
    private boolean stopped;
    private PdfReaderPagePictures<String> pictures;

    @Before public void start() {
        pictures = new PdfReaderPagePictures<>(new PdfReaderPagePictures.Painter<>() {
            @Override public Picture<String> paint(int page, Room room) {
                if (stopped) return null;
                String image = page + "/" + room.width;
                drawn.add(image);
                return new Picture<>(page, room, image, 100, 200);
            }

            @Override public void discard(String image) { givenBack.add(image); }
        }, background::add, main::add, picture -> arrived.add(picture.page));
    }

    @Test public void aPageAndItsNeighboursAreDrawnOnce() {
        pictures.around(4, 1, TALL);
        for (int round = 0; round < 2; round++) for (int page : new int[] {4, 5, 3}) pictures.draw(page);
        finish();
        pictures.draw(4);
        finish();
        assertEquals(List.of("4/300", "5/300", "3/300"), drawn);
        assertEquals(List.of(4, 5, 3), arrived);
        assertEquals(3, pictures.count());
        assertTrue(givenBack.isEmpty());
    }

    @Test public void onlyThePagesAroundTheOneBeingReadAreKept() {
        open(4);
        pictures.around(5, 1, TALL);
        assertEquals(List.of("3/300"), givenBack);
        assertNull(pictures.at(3));
        pictures.draw(6);
        finish();
        assertEquals(3, pictures.count());
        pictures.around(40, 1, TALL);
        assertEquals(0, pictures.count());
        assertEquals(4, givenBack.size());
        // And nothing is drawn for a page nobody is near.
        pictures.draw(4);
        assertTrue(background.isEmpty());
    }

    @Test public void aPictureOnTheScreenStaysUntilItIsReleased() {
        open(4);
        Picture<String> shown = pictures.at(4);
        assertNotNull(shown);
        pictures.hold(shown);
        pictures.hold(shown);
        pictures.around(9, 1, TALL);
        assertEquals(List.of("3/300", "5/300"), sorted(givenBack));
        pictures.release(shown);
        assertEquals(2, givenBack.size());
        pictures.release(shown);
        assertEquals(List.of("3/300", "4/300", "5/300"), sorted(givenBack));
    }

    @Test public void aPageLeftBeforeItsTurnIsNotDrawn() {
        pictures.around(1, 1, TALL);
        pictures.draw(1);
        pictures.draw(2);
        pictures.around(8, 1, TALL);
        pictures.draw(8);
        finish();
        assertEquals(List.of("8/300"), drawn);
        assertEquals(List.of(8), arrived);
    }

    @Test public void aPageLeftWhileItIsDrawnIsGivenBack() {
        pictures.around(1, 1, TALL);
        pictures.draw(1);
        background.remove().run();
        pictures.around(8, 1, TALL);
        finish();
        assertEquals(List.of("1/300"), givenBack);
        assertTrue(arrived.isEmpty());
    }

    /** Left and come back to within one moment: it must not stay missing. */
    @Test public void aPageComeBackToIsDrawnAfterAll() {
        pictures.around(1, 1, TALL);
        pictures.draw(1);
        pictures.around(8, 1, TALL);
        background.remove().run();
        pictures.around(1, 1, TALL);
        finish();
        assertEquals(List.of("1/300"), drawn);
        assertEquals(List.of(1), arrived);
    }

    @Test public void anotherRoomDrawsThePageAgainAndTheOldPictureServesUntilThen() {
        open(4);
        pictures.around(4, 1, WIDE);
        Picture<String> old = pictures.at(4);
        assertNotNull(old);
        assertSame(TALL, old.room);
        pictures.hold(old);
        pictures.draw(4);
        finish();
        assertEquals("4/600", pictures.at(4).image);
        assertTrue(givenBack.isEmpty());
        pictures.release(old);
        assertEquals(List.of("4/300"), givenBack);
    }

    @Test public void closingGivesEverythingBackAlsoWhatIsStillOnItsWay() {
        open(4);
        pictures.around(5, 1, TALL);
        pictures.draw(6);
        Picture<String> shown = pictures.at(5);
        pictures.hold(shown);
        background.remove().run();
        pictures.close();
        pictures.release(shown);
        finish();
        assertEquals(sorted(drawn), sorted(givenBack));
        assertEquals(0, pictures.count());
        pictures.draw(5);
        assertTrue(background.isEmpty());
    }

    @Test public void aStoppedPageIsNotTriedForEver() {
        pictures.around(1, 1, TALL);
        stopped = true;
        pictures.draw(1);
        finish();
        assertTrue(drawn.isEmpty());
        stopped = false;
        pictures.draw(1);
        finish();
        assertEquals(List.of("1/300"), drawn);
    }

    private void open(int page) {
        pictures.around(page, 1, TALL);
        for (int near : new int[] {page, page + 1, page - 1}) pictures.draw(near);
        finish();
    }

    private void finish() {
        while (!background.isEmpty() || !main.isEmpty()) {
            if (!background.isEmpty()) background.remove().run();
            if (!main.isEmpty()) main.remove().run();
        }
    }

    private static List<String> sorted(List<String> images) {
        List<String> all = new ArrayList<>(images);
        all.sort(null);
        return all;
    }
}
