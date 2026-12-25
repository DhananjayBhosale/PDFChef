package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.view.KeyEvent;

import org.junit.Test;

/**
 * The paper must move as it does on the web. The numbers here were computed with
 * components/UI/pageCurl.ts, components/UI/pageSteps.ts and services/pdfZoomGesture.ts in Node,
 * for a page of 340 by 480.
 */
public final class PdfReaderPaperMathTest {
    private static final double W = 340;
    private static final double H = 480;
    private static final double NEAR = 1e-6;

    @Test public void theFoldLiesWhereTheWebPutsIt() {
        // t, corner, then the fold: x, y, lift, radius, over.
        double[][] folds = {
                {0, 1, .980066578, .198669331, 428.583915248, 23.46, 0},
                {.1, 1, .983843693, .179029573, 375.001782618, 28.293025792, 45.439268174},
                {.35, 1, .991561894, .129634143, 243.874987352, 37.395342038, 155.480444968},
                {.5, 0, 1, 0, 146.54, 39.1, 193.46},
                {.5, -.6, .99820054, -.059964006, 131.842730234, 39.1, 207.545453344},
                {.8, -1, .999200107, -.039989334, 21.242860033, 32.652961346, 318.485176231},
                {1, 1, 1, 0, -28.152, 23.46, 368.152},
        };
        for (double[] row : folds) {
            PdfReaderPaperMath.Fold fold = PdfReaderPaperMath.foldAt(row[0], W, H, row[1]);
            assertArrayEquals("t " + row[0] + ", corner " + row[1],
                    new double[] {row[2], row[3], row[4], row[5], row[6]},
                    new double[] {fold.x, fold.y, fold.lift, fold.radius, fold.over}, NEAR);
        }
    }

    @Test public void theEdgeOfTheSheetComesAsFarAsOnTheWeb() {
        double[][] edges = {
                {.02, 1, 480, .206533181}, {.1, 1, 400, 5.809017703}, {.4, .3, 300, 188.934764797},
                {.7, -1, 20, 459.429959701}, {1, 0, 240, 662.602236347},
        };
        for (double[] row : edges) {
            assertEquals(row[3], PdfReaderPaperMath.edgeAt(row[0], W, H, row[1], row[2]), NEAR);
        }
    }

    @Test public void theFingerLiftsTheCornerItIsNear() {
        double[][] corners = {{0, -1}, {48, -1}, {200, -.208333333}, {240, 0}, {300, .3125}, {432, 1}, {480, 1}};
        for (double[] row : corners) assertEquals(row[1], PdfReaderPaperMath.cornerAt(row[0], H), NEAR);
    }

    @Test public void theSheetFollowsTheFinger() {
        // How far, at which height, forward or back, and how far through the turn that is.
        double[][] pulls = {
                {-5, 200, 1, 0}, {12, 460, 1, .095947266}, {90, 240, 1, .261230469}, {180, 30, 1, .344787598},
                {330, 470, 1, .529724121}, {900, 470, 1, 1}, {90, 600, 1, .217224121},
                {0, 100, 0, 1}, {60, 100, 0, .79840794}, {200, 300, 0, .328026465}, {500, 300, 0, 0},
        };
        for (double[] row : pulls) {
            assertEquals("pull " + row[0], row[3],
                    PdfReaderPaperMath.pullTo(row[0], row[1], W, H, row[2] == 1), NEAR);
        }
    }

    /** The free edge is under the finger, wherever on the page it is, until the sheet is over. */
    @Test public void theFreeEdgeStaysUnderTheFinger() {
        for (double y = 0; y <= H; y += 60) {
            for (double travel = 5; travel < 600; travel += 35) {
                double t = PdfReaderPaperMath.pullTo(travel, y, W, H, true);
                if (t >= 1) continue;
                double edge = PdfReaderPaperMath.edgeAt(t, W, H, PdfReaderPaperMath.cornerAt(y, H), y);
                assertEquals("at " + y + " pulled " + travel, travel, edge, .2);
            }
        }
    }

    @Test public void theTurnEasesLikeAHand() {
        double[][] eased = {
                {0, 0}, {.1, .053998861}, {.25, .213449238}, {.38, .4}, {.5, .577597582},
                {.75, .86367604}, {.9, .969429563}, {1, 1},
        };
        for (double[] row : eased) assertEquals(row[1], PdfReaderPaperMath.ease(row[0]), NEAR);
        assertEquals(1, PdfReaderPaperMath.fadeAt(.5), 0);
        assertEquals(0, PdfReaderPaperMath.fadeAt(1), 1e-12);
    }

    @Test public void aSheetLetGoFindsItsPlaceAtTheFingersSpeed() {
        // Travel, height, forward, speed; where it goes; t after 5 and 15 frames of 16 ms; frames until it lies.
        double[][] releases = {
                {60, 400, 1, 1.2, 1, .455443586, .838405971, 41}, {60, 400, 1, -.4, 0, .140195076, .041033659, 32},
                {150, 240, 1, 0, 1, .509754479, .847778766, 41}, {40, 100, 0, .9, 0, .561763422, .161125908, 41},
                {120, 100, 0, -.5, 1, .746280341, .928609843, 35},
        };
        for (double[] row : releases) {
            PdfReaderPaperMath.Spring spring =
                    PdfReaderPaperMath.release(row[0], row[1], W, H, row[2] == 1, row[3]);
            int frames = 0;
            boolean there = false;
            while (!there && frames < 200) {
                there = spring.step(16);
                frames++;
                if (frames == 5) assertEquals(row[5], spring.t, NEAR);
                if (frames == 15) assertEquals(row[6], spring.t, NEAR);
            }
            assertEquals(row[7], frames, 0);
            assertEquals(row[4], spring.t, .004);
        }
    }

    @Test public void aFlickTurnsAndAHesitationDoesNot() {
        assertTrue(PdfReaderPaperMath.turns(.31, 5, W));
        assertTrue(PdfReaderPaperMath.turns(0, W * .33, W));
        assertFalse(PdfReaderPaperMath.turns(0, W * .31, W));
        assertFalse(PdfReaderPaperMath.turns(-.2, W * .9, W));
        // Two fingers, or a call: always back.
        assertFalse(PdfReaderPaperMath.turns(-1, W, W));
        assertTrue(PdfReaderPaperMath.swipes(.31, 5));
        assertTrue(PdfReaderPaperMath.swipes(0, 61));
        assertFalse(PdfReaderPaperMath.swipes(0, 59));
    }

    @Test public void theOuterQuartersTurnThePage() {
        assertEquals(-1, PdfReaderPaperMath.stepForTap(0, false));
        assertEquals(-1, PdfReaderPaperMath.stepForTap(.25, false));
        assertEquals(0, PdfReaderPaperMath.stepForTap(.26, false));
        assertEquals(0, PdfReaderPaperMath.stepForTap(.74, false));
        assertEquals(1, PdfReaderPaperMath.stepForTap(.75, false));
        assertEquals(-1, PdfReaderPaperMath.stepForTap(1, true));
        assertEquals(1, PdfReaderPaperMath.stepForTap(.1, true));
    }

    @Test public void theKeysGoTheWayThePagesRun() {
        assertEquals(2, PdfReaderPaperMath.pageForKey(KeyEvent.KEYCODE_DPAD_LEFT, 3, 10, false));
        assertEquals(4, PdfReaderPaperMath.pageForKey(KeyEvent.KEYCODE_DPAD_LEFT, 3, 10, true));
        assertEquals(-1, PdfReaderPaperMath.pageForKey(KeyEvent.KEYCODE_DPAD_RIGHT, 9, 10, false));
        assertEquals(4, PdfReaderPaperMath.pageForKey(KeyEvent.KEYCODE_PAGE_DOWN, 3, 10, true));
        assertEquals(4, PdfReaderPaperMath.pageForKey(KeyEvent.KEYCODE_SPACE, 3, 10, false));
        assertEquals(2, PdfReaderPaperMath.pageForKey(KeyEvent.KEYCODE_PAGE_UP, 3, 10, true));
        assertEquals(-1, PdfReaderPaperMath.pageForKey(KeyEvent.KEYCODE_MOVE_HOME, 0, 10, false));
        assertEquals(9, PdfReaderPaperMath.pageForKey(KeyEvent.KEYCODE_MOVE_END, 3, 10, false));
        assertEquals(-1, PdfReaderPaperMath.pageForKey(KeyEvent.KEYCODE_VOLUME_DOWN, 3, 10, false));
    }

    @Test public void aZoomedPageStaysOverItsFrame() {
        assertEquals(245, PdfReaderPaperMath.clampPan(500, 340, 360, 2.5f), 0);
        assertEquals(-280, PdfReaderPaperMath.clampPan(-900, 480, 640, 2.5f), 0);
        assertEquals(0, PdfReaderPaperMath.clampPan(50, 340, 360, 1), 0);
        // The point under the fingers stays there.
        assertEquals(-40, PdfReaderPaperMath.panForZoom(10, 60, 1.5f, 3), 1e-4);
        assertEquals(-120, PdfReaderPaperMath.panForZoom(-20, 80, 1.5f, 3), 1e-4);
        assertEquals(PdfReaderPaperMath.MAX_ZOOM, PdfReaderPaperMath.clampZoom(9), 0);
        assertEquals(1, PdfReaderPaperMath.clampZoom(.4f), 0);
    }

    @Test public void aPageIsSeenWholeWhateverItsShape() {
        assertArrayEquals(new int[] {1000, 1500}, PdfReaderPaperMath.fit(600, 900, 1000, 2000));
        assertArrayEquals(new int[] {2000, 1000}, PdfReaderPaperMath.fit(200, 100, 2000, 1500));
        // A page as wide as a poster and one as thin as a till receipt.
        assertArrayEquals(new int[] {1000, 1000}, PdfReaderPaperMath.fit(14400, 14400, 1000, 2000));
        assertArrayEquals(new int[] {1, 2000}, PdfReaderPaperMath.fit(1, 14400, 1000, 2000));
        assertArrayEquals(new int[] {0, 0}, PdfReaderPaperMath.fit(600, 900, 0, 2000));
        assertTrue(PdfReaderPaperMath.sameShape(600, 900, 602, 900));
        assertFalse(PdfReaderPaperMath.sameShape(600, 900, 900, 600));
    }
}
