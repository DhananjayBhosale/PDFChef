package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import static androidx.test.espresso.Espresso.onView;
import static androidx.test.espresso.action.ViewActions.click;
import static androidx.test.espresso.action.ViewActions.replaceText;
import static androidx.test.espresso.assertion.ViewAssertions.matches;
import static androidx.test.espresso.matcher.RootMatchers.isDialog;
import static androidx.test.espresso.matcher.ViewMatchers.isChecked;
import static androidx.test.espresso.matcher.ViewMatchers.isDisplayed;
import static androidx.test.espresso.matcher.ViewMatchers.withId;
import static androidx.test.espresso.matcher.ViewMatchers.withText;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import android.app.Dialog;
import android.app.UiAutomation;
import android.content.Context;
import android.content.pm.ActivityInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.pdf.PdfDocument;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.util.Log;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.EditText;
import android.widget.ImageButton;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatDelegate;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.PdfChefApplication;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.R;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents.AndroidDocumentIngressPolicy;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents.DocumentLifecycleCoordinator;
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader;
import com.tom_roush.pdfbox.pdmodel.PDDocument;
import com.tom_roush.pdfbox.pdmodel.common.PDRectangle;
import com.tom_roush.pdfbox.pdmodel.interactive.action.PDActionURI;
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitDestination;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.outline.PDDocumentOutline;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.outline.PDOutlineItem;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.lang.reflect.Field;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Function;

/**
 * "Page by page" on a real screen: the switch, the sheet in the finger, taps, keys, Go to, search,
 * links, zoom, the way back to the scroll, and that nothing of it is left behind.
 */
@RunWith(AndroidJUnit4.class)
public final class PdfReaderPagesInstrumentedTest {
    private static final String TAG = "PdfReaderPagesTest";
    private static final int PAGES = 12;
    /** Page 3 is turned and page 4 cropped in the file itself. */
    private static final int TURNED_PAGE = 10;
    private static final int CROPPED_PAGE = 11;
    private static final int SEARCHED_PAGE = 7;
    private static final String SEARCHED = "marmalade";
    private static final String WEB_LINK = "https://example.com/recipes";

    private static final int OPEN_SECONDS = 30;
    private static final int TURN_SECONDS = 10;

    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private final UiAutomation device = InstrumentationRegistry.getInstrumentation().getUiAutomation();
    private String animations;
    private long downAt;
    private boolean fingerIsDown;

    @Before public void prepare() throws Exception {
        animations = shell("settings get global animator_duration_scale").trim();
        shell("settings put global animator_duration_scale 1");
        PdfReaderViewMode.store(context).edit().clear().commit();
        language(null);
        PdfReaderPaper.slowTurns = 0;
    }

    @After public void restore() throws Exception {
        // A finger left down by a test that failed would make the system refuse every later touch.
        if (fingerIsDown) touch(MotionEvent.ACTION_CANCEL, 0, 0);
        shell(animations.isEmpty() || animations.equals("null") ? "settings delete global animator_duration_scale"
                : "settings put global animator_duration_scale " + animations);
        PdfReaderViewMode.store(context).edit().clear().commit();
        language(null);
    }

    @Test public void theSwitchTurnsPagesAndTheScrollFindsTheSamePageAgain() throws Exception {
        try (StoredPdf pdf = new StoredPdf(createPdf()); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForScrollAt(reader, 1);
            assertNull("the PDF scrolls until the person chooses", pagesView(reader));
            assertFalse(hasThread(PdfReaderPaperDrawer.THREAD));

            openCard(reader);
            inCard(R.id.pdf_reader_view_scroll).check(matches(isChecked()));
            capture(reader, "pages-01-switch.png");
            chooseInCard(reader, R.id.pdf_reader_view_pages);
            waitForPage(reader, 1);
            assertTrue(PdfReaderViewMode.isPageByPage(PdfReaderViewMode.store(context)));
            assertFalse("the scroll under the page is out of sight", read(reader, activity ->
                    ((View) field(activity, "pdfView")).isShown()));

            waitForSheets(reader);
            capture(reader, "pages-02-whole.png");
            swipe(reader, .85f, .2f, .6f);
            waitForPage(reader, 2);
            swipe(reader, .15f, .8f, .6f);
            waitForPage(reader, 1);
            // Nothing lies before the first page.
            swipe(reader, .15f, .8f, .6f);
            waitForPage(reader, 1);

            tap(reader, .92f, .5f);
            waitForPage(reader, 2);
            tap(reader, .92f, .5f);
            waitForPage(reader, 3);
            tap(reader, .08f, .5f);
            waitForPage(reader, 2);

            openCard(reader);
            inCard(R.id.pdf_reader_view_pages).check(matches(isChecked()));
            onView(withId(R.id.pdf_reader_go_to_field)).inRoot(isDialog()).perform(replaceText("9"));
            waitForStillCard(reader);
            onView(withId(R.id.pdf_reader_go_to_go)).inRoot(isDialog()).perform(click());
            waitForPage(reader, 9);
            openCard(reader);
            onView(withText(string(reader, R.string.pdf_reader_go_to_back, 2))).inRoot(isDialog())
                    .check(matches(isDisplayed())).perform(click());
            waitForPage(reader, 2);

            search(reader);
            waitForPage(reader, SEARCHED_PAGE);
            assertTrue("every match is marked", read(reader, activity ->
                    !((PdfReaderPageMarks) call(field(activity, "pagesView"), "marksOn", SEARCHED_PAGE - 1)).isEmpty()));
            capture(reader, "pages-03-search.png");
            read(reader, activity -> activity.findViewById(R.id.pdf_reader_back).performClick());
            read(reader, activity -> {
                call(activity, "setSearchActive", false);
                return null;
            });
            waitForPage(reader, SEARCHED_PAGE);

            openCard(reader);
            chooseInCard(reader, R.id.pdf_reader_view_scroll);
            waitForScrollAt(reader, SEARCHED_PAGE);
            assertNull(pagesView(reader));
            capture(reader, "pages-04-back-in-the-scroll.png");
        }
    }

    @Test public void theSheetLooksLikePaperInTheFingers() throws Exception {
        startPageByPage();
        try (StoredPdf pdf = new StoredPdf(createPdf()); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForPage(reader, 1);
            turnWithKeys(reader, KeyEvent.KEYCODE_PAGE_DOWN);
            waitForPage(reader, 2);
            waitForSheets(reader);
            hold(reader, .92f, .9f, .42f, .84f, "pages-10-finger-low.png");
            waitForPage(reader, 2);
            hold(reader, .92f, .5f, .4f, .5f, "pages-11-finger-middle.png");
            waitForPage(reader, 2);
            hold(reader, .92f, .14f, .42f, .2f, "pages-12-finger-high.png");
            waitForPage(reader, 2);
            hold(reader, .12f, .7f, .5f, .7f, "pages-13-going-back.png");
            waitForPage(reader, 2);
            Log.i(TAG, "turns this machine drew too slowly: " + PdfReaderPaper.slowTurns);
            PdfReaderPaper.slowTurns = 0;

            // By itself, in the middle of its turn.
            tap(reader, .92f, .5f);
            Thread.sleep(260);
            capture(reader, "pages-14-turning.png");
            waitForPage(reader, 3);
            // Pages of other shapes stand near the end.
            turnWithKeys(reader, KeyEvent.KEYCODE_MOVE_END);
            waitForPage(reader, PAGES);
            tap(reader, .08f, .5f);
            waitForPage(reader, CROPPED_PAGE);
            capture(reader, "pages-16-cropped-page.png");
            tap(reader, .08f, .5f);
            waitForPage(reader, TURNED_PAGE);
            capture(reader, "pages-15-turned-page.png");
            assertTrue("a page turned in the file lies on its side", read(reader, activity -> {
                PdfReaderPagePictures.Picture<?> shown = shown(activity);
                return shown.pageWidth > shown.pageHeight;
            }));
        }
    }

    @Test public void theSheetLooksLikePaperInTheDarkAndOnItsSide() throws Exception {
        startPageByPage();
        try (StoredPdf pdf = new StoredPdf(createPdf()); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForPage(reader, 1);
            reader.onActivity(activity -> activity.getDelegate().setLocalNightMode(AppCompatDelegate.MODE_NIGHT_YES));
            waitForPage(reader, 1);
            waitForSheets(reader);
            capture(reader, "pages-20-dark-whole.png");
            hold(reader, .92f, .86f, .42f, .8f, "pages-21-dark-turn.png");
            waitForPage(reader, 1);

            reader.onActivity(activity ->
                    activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE));
            assertTrue(waitUntil(TURN_SECONDS, () -> read(reader, activity ->
                    activity.findViewById(R.id.pdf_reader_container).getWidth()
                            > activity.findViewById(R.id.pdf_reader_container).getHeight())));
            waitForPage(reader, 1);
            waitForSheets(reader);
            hold(reader, .62f, .86f, .45f, .8f, "pages-22-landscape.png");
            waitForPage(reader, 1);
        }
    }

    @Test public void rightToLeftThePagesRunTheOtherWay() throws Exception {
        language("ar");
        startPageByPage();
        try (StoredPdf pdf = new StoredPdf(createPdf()); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForPage(reader, 1);
            waitForSheets(reader);
            hold(reader, .08f, .86f, .58f, .8f, "pages-30-right-to-left.png");
            waitForPage(reader, 1);
            swipe(reader, .15f, .8f, .6f);
            waitForPage(reader, 2);
            tap(reader, .08f, .5f);
            waitForPage(reader, 3);
            tap(reader, .92f, .5f);
            waitForPage(reader, 2);
            turnWithKeys(reader, KeyEvent.KEYCODE_DPAD_LEFT);
            waitForPage(reader, 3);
            openCard(reader);
            capture(reader, "pages-31-right-to-left-switch.png");
        }
    }

    @Test public void aZoomedPageIsMovedAndIsWholeAgainOnTheNextPage() throws Exception {
        startPageByPage();
        try (StoredPdf pdf = new StoredPdf(createPdf()); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForPage(reader, 1);
            doubleTap(reader, .45f, .35f);
            assertTrue(waitUntil(TURN_SECONDS, () -> number(reader, "zoom") == 2.5f));
            assertTrue("the part in sight is drawn sharp", waitUntil(TURN_SECONDS, () ->
                    read(reader, activity -> field(field(activity, "pagesView"), "sharp") != null)));
            capture(reader, "pages-40-zoomed.png");
            float before = number(reader, "panX");
            swipe(reader, .8f, .3f, .6f);
            assertTrue("a finger moves it", number(reader, "panX") < before);
            tap(reader, .95f, .5f);
            Thread.sleep(600);
            assertEquals("and does not turn it", label(reader, 1), shownLabel(reader));
            // The last tap brought the bars down; they come back.
            tap(reader, .5f, .5f);
            Thread.sleep(600);
            turnWithKeys(reader, KeyEvent.KEYCODE_DPAD_RIGHT);
            waitForPage(reader, 2);
            assertEquals(1f, number(reader, "zoom"), 0f);

            pinch(reader);
            assertTrue(waitUntil(TURN_SECONDS, () -> number(reader, "zoom") > 1.5f));
            doubleTap(reader, .5f, .5f);
            assertTrue(waitUntil(TURN_SECONDS, () -> number(reader, "zoom") == 1f));
        }
    }

    @Test public void tapsInTheMiddleHideTheBarsAndLinksAreFollowed() throws Exception {
        startPageByPage();
        try (StoredPdf pdf = new StoredPdf(createPdf()); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForPage(reader, 1);
            tap(reader, .5f, .3f);
            assertTrue(waitUntil(TURN_SECONDS, () -> !isBarShown(reader)));
            waitForPage(reader, 1);
            capture(reader, "pages-50-full-screen.png");
            tap(reader, .5f, .3f);
            assertTrue(waitUntil(TURN_SECONDS, () -> isBarShown(reader)));
            waitForPage(reader, 1);

            // The link to page 8 lies at the side of page 1, where a tap turns the page.
            float[] inner = spot(reader, 520, 700);
            tapAt(inner[0], inner[1]);
            waitForPage(reader, 8);

            turnWithKeys(reader, KeyEvent.KEYCODE_MOVE_HOME);
            waitForPage(reader, 1);
            AtomicReference<String> opened = new AtomicReference<>();
            reader.onActivity(activity -> ((androidx.pdf.view.PdfView) field(activity, "pdfView"))
                    .setLinkClickListener(link -> {
                        opened.set(link.getUri().toString());
                        return true;
                    }));
            float[] outer = spot(reader, 300, 700);
            tapAt(outer[0], outer[1]);
            assertTrue(waitUntil(TURN_SECONDS, () -> opened.get() != null));
            assertEquals(WEB_LINK, opened.get());
            assertEquals(label(reader, 1), shownLabel(reader));
            assertTrue("a link leaves the bars alone", isBarShown(reader));
        }
    }

    @Test public void keysAndScreenReadersTurnPagesToo() throws Exception {
        startPageByPage();
        try (StoredPdf pdf = new StoredPdf(createPdf()); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForPage(reader, 1);
            turnWithKeys(reader, KeyEvent.KEYCODE_SPACE);
            waitForPage(reader, 2);
            turnWithKeys(reader, KeyEvent.KEYCODE_MOVE_END);
            waitForPage(reader, PAGES);
            turnWithKeys(reader, KeyEvent.KEYCODE_PAGE_UP);
            waitForPage(reader, PAGES - 1);

            assertTrue(read(reader, activity -> pages(activity)
                    .performAccessibilityAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD, null)));
            waitForPage(reader, PAGES);
            assertFalse("no page follows the last one", read(reader, activity -> pages(activity)
                    .performAccessibilityAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD, null)));
            assertEquals(label(reader, PAGES), read(reader, activity ->
                    pages(activity).createAccessibilityNodeInfo().getContentDescription().toString()));
        }
    }

    @Test public void quickTurnsAllCountAndWithoutAnimationsPagesChangeAtOnce() throws Exception {
        startPageByPage();
        try (StoredPdf pdf = new StoredPdf(createPdf())) {
            try (ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
                waitForPage(reader, 1);
                waitForSheets(reader);
                for (int turn = 0; turn < 5; turn++) {
                    tap(reader, .92f, .5f);
                    Thread.sleep(90);
                }
                capture(reader, "pages-60-leafing.png");
                waitForPage(reader, 6);
                for (int turn = 0; turn < 3; turn++) turnWithKeys(reader, KeyEvent.KEYCODE_DPAD_LEFT);
                waitForPage(reader, 3);
                assertTrue("only the page and its neighbours are kept", picturesKept(reader) <= 3);
            }
            shell("settings put global animator_duration_scale 0");
            try (ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
                // The document opens again on the page it was left on, in the same way.
                waitForPage(reader, 3);
                assertNull("no sheets are made ready", read(reader, activity -> field(pages(activity), "paper")));
                assertFalse(hasThread(PdfReaderPaperDrawer.THREAD));
                tap(reader, .92f, .5f);
                waitForPage(reader, 4);
                swipe(reader, .15f, .8f, .6f);
                waitForPage(reader, 3);
            }
        }
    }

    /** On a phone too slow for paper the pages turn flat; leafing passes pages whose pictures are given back meanwhile. */
    @Test public void leafingFastThroughFlatPagesEndsOnTheRightPage() throws Exception {
        startPageByPage();
        try (StoredPdf pdf = new StoredPdf(createPdf()); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForPage(reader, 1);
            for (int round = 0; round < 4; round++) {
                PdfReaderPaper.slowTurns = 2;
                for (int turn = 0; turn < 5; turn++) turnWithKeys(reader, KeyEvent.KEYCODE_DPAD_RIGHT);
                waitForPage(reader, 6);
                for (int turn = 0; turn < 5; turn++) turnWithKeys(reader, KeyEvent.KEYCODE_DPAD_LEFT);
                waitForPage(reader, 1);
            }
            assertNull("the pages turned flat", read(reader, activity -> field(pages(activity), "paper")));
        }
    }

    @Test public void afterTheViewChangedSizeTheFirstSheetLiesExactlyOnItsPage() throws Exception {
        startPageByPage();
        try (StoredPdf pdf = new StoredPdf(createPdf()); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForPage(reader, 1);
            waitForSheets(reader);
            // A turn, so the sheets have been drawn at the size the view has now.
            tap(reader, .92f, .5f);
            waitForPage(reader, 2);
            reader.onActivity(activity -> {
                View view = pages(activity);
                view.getLayoutParams().height = view.getHeight() - 160;
                view.requestLayout();
            });
            waitForPage(reader, 2);
            waitForSheets(reader);
            int page = topOfTheBluePicture(reader);
            reader.onActivity(activity -> {
                @SuppressWarnings("unchecked") PdfReaderPagePictures.Picture<Bitmap> sheet =
                        (PdfReaderPagePictures.Picture<Bitmap>) shown(activity);
                // One frame, with the sheet still flat.
                ((PdfReaderPaper) field(pages(activity), "paper")).pull(sheet, true, false,
                        (Rect) call(pages(activity), "placeOf", sheet), () -> { });
            });
            Thread.sleep(400);
            assertTrue(read(reader, activity -> isTurning(activity)));
            assertEquals("the sheet lies on its page", page, topOfTheBluePicture(reader), 1);
            reader.onActivity(activity -> ((PdfReaderPaper) field(pages(activity), "paper")).finish());
            waitForPage(reader, 2);
        }
    }

    /** Where the blue picture of page 2 begins on the screen. */
    private int topOfTheBluePicture(ActivityScenario<PdfReaderActivity> reader) {
        float[] from = spot(reader, 500, 0);
        float[] to = spot(reader, 500, 300);
        Bitmap screen = device.takeScreenshot().copy(Bitmap.Config.ARGB_8888, false);
        for (int y = (int) from[1]; y < to[1]; y++) {
            int color = screen.getPixel((int) from[0], y);
            if (Color.blue(color) > Color.red(color) + 40) return y;
        }
        fail("page 2 is not in view");
        return 0;
    }

    @Test public void whereNoSheetCanBeDrawnPagesTurnFlat() throws Exception {
        PdfReaderPaper.slowTurns = 2;
        startPageByPage();
        try (StoredPdf pdf = new StoredPdf(createPdf()); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForPage(reader, 1);
            assertFalse(hasThread(PdfReaderPaperDrawer.THREAD));
            assertTrue("the next page is ready", waitUntil(TURN_SECONDS, () -> picturesKept(reader) == 2));
            shell("settings put global animator_duration_scale 5");
            Thread.sleep(300);
            tap(reader, .92f, .5f);
            Thread.sleep(330);
            capture(reader, "pages-70-flat.png");
            waitForPage(reader, 2);
        } finally {
            PdfReaderPaper.slowTurns = 0;
        }
    }

    @Test public void turningThePhoneInTheMiddleOfATurnDoesNoHarm() throws Exception {
        startPageByPage();
        try (StoredPdf pdf = new StoredPdf(createPdf()); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForPage(reader, 1);
            tap(reader, .92f, .5f);
            waitForPage(reader, 2);
            waitForSheets(reader);
            float[] at = place(reader, .92f, .7f);
            touch(MotionEvent.ACTION_DOWN, at[0], at[1]);
            slide(at, place(reader, .4f, .7f), 12);
            assertTrue("the sheet is in the air", read(reader, activity -> isTurning(activity)));
            reader.onActivity(activity ->
                    activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE));
            assertTrue(waitUntil(TURN_SECONDS, () -> read(reader, activity ->
                    activity.findViewById(R.id.pdf_reader_container).getWidth()
                            > activity.findViewById(R.id.pdf_reader_container).getHeight())));
            float[] now = place(reader, .3f, .7f);
            touch(MotionEvent.ACTION_UP, now[0], now[1]);
            waitForPage(reader, 2);
            capture(reader, "pages-80-after-rotation.png");
            waitForSheets(reader);
            tap(reader, .95f, .5f);
            waitForPage(reader, 3);
            // And once more while the sheet turns by itself.
            tap(reader, .95f, .5f);
            Thread.sleep(150);
            reader.onActivity(activity ->
                    activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT));
            waitForPage(reader, 4);
            reader.recreate();
            waitForPage(reader, 4);
        }
    }

    @Test public void leavingTheModeGivesEverythingBack() throws Exception {
        try (StoredPdf pdf = new StoredPdf(createPdf()); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForScrollAt(reader, 1);
            Log.i(TAG, "memory in the scroll: " + graphics());
            PdfReaderPagesView[] left = new PdfReaderPagesView[4];
            for (int round = 0; round < left.length; round++) {
                openCard(reader);
                chooseInCard(reader, R.id.pdf_reader_view_pages);
                int page = round + 1;
                waitForPage(reader, page);
                waitForSheets(reader);
                left[round] = pagesView(reader);
                assertTrue(picturesKept(reader) <= 3);
                tap(reader, .92f, .5f);
                waitForPage(reader, page + 1);
                Log.i(TAG, "memory page by page: " + graphics());
                openCard(reader);
                chooseInCard(reader, R.id.pdf_reader_view_scroll);
                waitForScrollAt(reader, page + 1);
            }
            assertTrue("the drawing threads end", waitUntil(TURN_SECONDS, () ->
                    !hasThread(PdfReaderPaperDrawer.THREAD) && !hasThread("pdfchef-reader-pages")));
            for (PdfReaderPagesView gone : left) {
                assertNull(field(gone, "shown"));
                assertNull(field(gone, "base"));
                assertEquals(0, ((PdfReaderPagePictures<?>) field(gone, "pictures")).count());
            }
            Log.i(TAG, "memory back in the scroll: " + graphics());
        }
        assertFalse(hasThread(PdfReaderPaperDrawer.THREAD));
    }

    @Test public void aDragFromTheEdgeIsTheSystemsAndOnePageHasNoSwitch() throws Exception {
        startPageByPage();
        try (StoredPdf pdf = new StoredPdf(createPdf()); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForPage(reader, 1);
            turnWithKeys(reader, KeyEvent.KEYCODE_PAGE_DOWN);
            waitForPage(reader, 2);
            waitForSheets(reader);
            Integer edge = read(reader, activity -> ViewCompat.getRootWindowInsets(pages(activity))
                    .getInsets(WindowInsetsCompat.Type.systemGestures()).left);
            Log.i(TAG, "the system's edge is " + edge + " px wide");
            assertFalse("a drag that starts there takes no sheet", edge > 0 && read(reader, activity -> {
                PdfReaderPagesView view = pages(activity);
                long now = SystemClock.uptimeMillis();
                for (int step = 0; step <= 10; step++) {
                    MotionEvent event = MotionEvent.obtain(now, now + step * 10,
                            step == 0 ? MotionEvent.ACTION_DOWN : MotionEvent.ACTION_MOVE,
                            edge / 2f + step * view.getWidth() / 20f, view.getHeight() / 2f, 0);
                    view.dispatchTouchEvent(event);
                    event.recycle();
                }
                boolean turning = isTurning(activity);
                MotionEvent cancel = MotionEvent.obtain(now, now + 120, MotionEvent.ACTION_CANCEL, 0, 0, 0);
                view.dispatchTouchEvent(cancel);
                cancel.recycle();
                return turning;
            }));
        }
        try (StoredPdf pdf = new StoredPdf(createPdf(1)); ActivityScenario<PdfReaderActivity> reader = pdf.launch()) {
            waitForScrollAt(reader, 1);
            assertNull("one page scrolls, whatever was chosen", pagesView(reader));
            assertTrue(waitUntil(OPEN_SECONDS, () -> read(reader, activity ->
                    activity.findViewById(R.id.pdf_reader_page).isClickable())));
            openCard(reader);
            assertFalse(read(reader, activity -> ((Dialog) field(activity, "goToDialog"))
                    .findViewById(R.id.pdf_reader_view_switch).isShown()));
        }
    }

    /* -------------------------------------------------------------- fingers -- */

    private void touch(int action, float x, float y) {
        long now = SystemClock.uptimeMillis();
        if (action == MotionEvent.ACTION_DOWN) downAt = now;
        fingerIsDown = action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_MOVE;
        MotionEvent event = MotionEvent.obtain(downAt, now, action, x, y, 0);
        event.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        assertTrue("the touch was taken", device.injectInputEvent(event, true));
        event.recycle();
    }

    private void slide(float[] from, float[] to, int steps) throws InterruptedException {
        for (int step = 1; step <= steps; step++) {
            float part = (float) step / steps;
            touch(MotionEvent.ACTION_MOVE, from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part);
            Thread.sleep(12);
        }
    }

    private void swipe(ActivityScenario<PdfReaderActivity> reader, float from, float to, float y) throws Exception {
        float[] start = place(reader, from, y);
        float[] end = place(reader, to, y);
        touch(MotionEvent.ACTION_DOWN, start[0], start[1]);
        slide(start, end, 8);
        touch(MotionEvent.ACTION_UP, end[0], end[1]);
    }

    /** Pulls the sheet and keeps it there for a picture, then lets it fall back. */
    private void hold(ActivityScenario<PdfReaderActivity> reader, float fromX, float fromY, float toX, float toY,
            String picture) throws Exception {
        float[] start = place(reader, fromX, fromY);
        float[] end = place(reader, toX, toY);
        touch(MotionEvent.ACTION_DOWN, start[0], start[1]);
        slide(start, end, 14);
        Thread.sleep(300);
        assertTrue("the sheet is in the finger", read(reader, activity -> isTurning(activity)));
        capture(reader, picture);
        slide(end, start, 14);
        Thread.sleep(80);
        touch(MotionEvent.ACTION_UP, start[0], start[1]);
    }

    private void tap(ActivityScenario<PdfReaderActivity> reader, float x, float y) throws Exception {
        float[] at = place(reader, x, y);
        tapAt(at[0], at[1]);
    }

    private void tapAt(float x, float y) {
        touch(MotionEvent.ACTION_DOWN, x, y);
        touch(MotionEvent.ACTION_UP, x, y);
    }

    private void doubleTap(ActivityScenario<PdfReaderActivity> reader, float x, float y) throws Exception {
        tap(reader, x, y);
        Thread.sleep(70);
        tap(reader, x, y);
    }

    private void pinch(ActivityScenario<PdfReaderActivity> reader) throws Exception {
        float[] middle = place(reader, .5f, .5f);
        for (int step = 0; step <= 14; step++) {
            float apart = 90 + step * 22;
            if (step == 0) {
                touch(MotionEvent.ACTION_DOWN, middle[0], middle[1] - apart);
                fingers(MotionEvent.ACTION_POINTER_DOWN | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT), middle, apart);
            } else {
                fingers(MotionEvent.ACTION_MOVE, middle, apart);
            }
            Thread.sleep(14);
        }
        float apart = 90 + 14 * 22;
        fingers(MotionEvent.ACTION_POINTER_UP | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT), middle, apart);
        touch(MotionEvent.ACTION_UP, middle[0], middle[1] - apart);
    }

    private void fingers(int action, float[] middle, float apart) {
        MotionEvent.PointerProperties[] who = new MotionEvent.PointerProperties[2];
        MotionEvent.PointerCoords[] where = new MotionEvent.PointerCoords[2];
        for (int finger = 0; finger < 2; finger++) {
            who[finger] = new MotionEvent.PointerProperties();
            who[finger].id = finger;
            who[finger].toolType = MotionEvent.TOOL_TYPE_FINGER;
            where[finger] = new MotionEvent.PointerCoords();
            where[finger].x = middle[0];
            where[finger].y = middle[1] + (finger == 0 ? -apart : apart);
            where[finger].pressure = 1;
            where[finger].size = 1;
        }
        MotionEvent event = MotionEvent.obtain(downAt, SystemClock.uptimeMillis(), action, 2, who, where,
                0, 0, 1, 1, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0);
        assertTrue(device.injectInputEvent(event, true));
        event.recycle();
    }

    private static void turnWithKeys(ActivityScenario<PdfReaderActivity> reader, int key) {
        InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(key);
    }

    /** A place in the page view, as shares of its size, on the screen. */
    private static float[] place(ActivityScenario<PdfReaderActivity> reader, float x, float y) {
        return read(reader, activity -> {
            View view = activity.findViewById(R.id.pdf_reader_container);
            int[] at = new int[2];
            view.getLocationOnScreen(at);
            return new float[] {at[0] + x * view.getWidth(), at[1] + y * view.getHeight()};
        });
    }

    /** A point of the page in view, in the page's own points, on the screen. */
    private static float[] spot(ActivityScenario<PdfReaderActivity> reader, float x, float y) {
        return read(reader, activity -> {
            PdfReaderPagesView view = pages(activity);
            Rect box = (Rect) call(view, "placeOf", shown(activity));
            int[] at = new int[2];
            view.getLocationOnScreen(at);
            return new float[] {at[0] + box.left + x / shown(activity).pageWidth * box.width(),
                    at[1] + box.top + y / shown(activity).pageHeight * box.height()};
        });
    }

    /* ----------------------------------------------------------------- card -- */

    private static void openCard(ActivityScenario<PdfReaderActivity> reader) throws Exception {
        onView(withId(R.id.pdf_reader_page)).perform(click());
        waitForStillCard(reader);
    }

    private static androidx.test.espresso.ViewInteraction inCard(int id) {
        return onView(withId(id)).inRoot(isDialog());
    }

    private static void chooseInCard(ActivityScenario<PdfReaderActivity> reader, int id) throws Exception {
        inCard(id).check(matches(isDisplayed())).perform(click());
        assertTrue("choosing closes the card", waitUntil(TURN_SECONDS, () ->
                read(reader, activity -> field(activity, "goToDialog") == null)));
    }

    private static void waitForStillCard(ActivityScenario<PdfReaderActivity> reader) throws Exception {
        String[] last = {null};
        int[] still = {0};
        assertTrue("the card opens and rests", waitUntil(TURN_SECONDS, () -> {
            String place = read(reader, activity -> {
                Dialog card = (Dialog) field(activity, "goToDialog");
                View go = card == null || !card.isShowing() ? null : card.findViewById(R.id.pdf_reader_go_to_go);
                if (go == null || !go.isLaidOut() || !go.hasWindowFocus()) return null;
                int[] at = new int[2];
                go.getLocationOnScreen(at);
                return at[0] + "," + at[1];
            });
            still[0] = place != null && place.equals(last[0]) ? still[0] + 1 : 0;
            last[0] = place;
            return still[0] >= 6;
        }));
    }

    private static void search(ActivityScenario<PdfReaderActivity> reader) throws Exception {
        reader.onActivity(activity -> activity.findViewById(R.id.pdf_reader_search).performClick());
        reader.onActivity(activity -> ((EditText) field(activity, "searchInput")).setText(SEARCHED));
        assertTrue("the word is found", waitUntil(OPEN_SECONDS, () -> read(reader, activity ->
                ((ImageButton) field(activity, "searchNextButton")).isEnabled())));
    }

    /* -------------------------------------------------------------- waiting -- */

    /** The page is in view and named in the bar, and nothing moves any more. */
    private static void waitForPage(ActivityScenario<PdfReaderActivity> reader, int page) throws Exception {
        int[] still = {0};
        boolean there = waitUntil(OPEN_SECONDS, () -> {
            boolean now = read(reader, activity -> {
                PdfReaderPagesView view = (PdfReaderPagesView) field(activity, "pagesView");
                if (view == null || shown(activity) == null || isTurning(activity)) return false;
                PdfReaderPagePictures.Picture<?> shown = shown(activity);
                return shown.page == page - 1 && field(view, "base") == shown && field(view, "flat") == null
                        && shown.room.equals(call(view, "room"));
            }) && label(reader, page).equals(shownLabel(reader));
            still[0] = now ? still[0] + 1 : 0;
            return still[0] >= 4;
        });
        // A slow machine is not what is tested here, unless a test says so.
        if (PdfReaderPaper.slowTurns < 2) PdfReaderPaper.slowTurns = 0;
        if (there) return;
        assertEquals(label(reader, page), shownLabel(reader));
        fail("page " + page + " is named but not in view: " + read(reader, activity -> {
            PdfReaderPagePictures.Picture<?> shown = field(activity, "pagesView") == null ? null : shown(activity);
            return (shown == null ? "none" : "page " + (shown.page + 1)) + ", turning: " + isTurning(activity);
        }));
    }

    /** The page and its neighbours are with the graphics chip, so a finger finds a sheet to hold. */
    private static void waitForSheets(ActivityScenario<PdfReaderActivity> reader) throws Exception {
        assertTrue("the sheets are ready", waitUntil(OPEN_SECONDS, () -> read(reader, activity -> {
            PdfReaderPagesView view = pages(activity);
            PdfReaderPaper paper = (PdfReaderPaper) field(view, "paper");
            PdfReaderPagePictures<?> pictures = (PdfReaderPagePictures<?>) field(view, "pictures");
            int here = shown(activity).page;
            for (int page = Math.max(0, here - 1); page <= Math.min(PAGES - 1, here + 1); page++) {
                @SuppressWarnings("unchecked") PdfReaderPagePictures.Picture<Bitmap> picture =
                        (PdfReaderPagePictures.Picture<Bitmap>) pictures.at(page);
                if (paper == null || picture == null) return false;
                boolean same = PdfReaderPaperMath.sameShape(picture.pageWidth, picture.pageHeight,
                        shown(activity).pageWidth, shown(activity).pageHeight);
                if (same && !paper.has(picture, (PdfReaderPageMarks) call(view, "marksOn", page))) return false;
            }
            return true;
        })));
    }

    private static void waitForScrollAt(ActivityScenario<PdfReaderActivity> reader, int page) throws Exception {
        int count = read(reader, activity -> (Integer) field(activity, "pageCount"));
        int[] still = {0};
        assertTrue("the scroll shows page " + page + ", it says " + shownLabel(reader) + " of " + count,
                waitUntil(OPEN_SECONDS, () -> {
                    boolean now = read(reader, activity -> {
                        androidx.pdf.view.PdfView view = (androidx.pdf.view.PdfView) field(activity, "pdfView");
                        if (view == null || !view.isShown() || field(activity, "goToDialog") != null) return false;
                        int first = view.getFirstVisiblePage();
                        return (Integer) field(activity, "currentPage") == page && (Integer) field(activity, "pageCount") > 0
                                && page - 1 >= first && page - 1 < first + view.getVisiblePagesCount();
                    });
                    still[0] = now ? still[0] + 1 : 0;
                    return still[0] >= 6;
                }));
    }

    private static boolean waitUntil(int seconds, BooleanSupplier condition) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(seconds);
        while (System.nanoTime() < deadline) {
            if (condition.getAsBoolean()) return true;
            Thread.sleep(60);
        }
        return condition.getAsBoolean();
    }

    /* ----------------------------------------------------- state of the reader -- */

    private static <T> T read(ActivityScenario<PdfReaderActivity> reader, Function<PdfReaderActivity, T> question) {
        AtomicReference<T> answer = new AtomicReference<>();
        reader.onActivity(activity -> answer.set(question.apply(activity)));
        return answer.get();
    }

    private static String string(ActivityScenario<PdfReaderActivity> reader, int id, Object... arguments) {
        return read(reader, activity -> activity.getString(id, arguments));
    }

    private static String label(ActivityScenario<PdfReaderActivity> reader, int page) {
        return read(reader, activity -> activity.getString(R.string.pdf_reader_page_of, page,
                (Integer) field(activity, "pageCount")));
    }

    private static String shownLabel(ActivityScenario<PdfReaderActivity> reader) {
        return read(reader, activity -> ((TextView) activity.findViewById(R.id.pdf_reader_page)).getText().toString());
    }

    private static boolean isBarShown(ActivityScenario<PdfReaderActivity> reader) {
        return read(reader, activity -> activity.findViewById(R.id.pdf_reader_top_bar).isShown());
    }

    private static PdfReaderPagesView pagesView(ActivityScenario<PdfReaderActivity> reader) {
        return read(reader, activity -> (PdfReaderPagesView) field(activity, "pagesView"));
    }

    private static PdfReaderPagesView pages(PdfReaderActivity activity) {
        PdfReaderPagesView view = (PdfReaderPagesView) field(activity, "pagesView");
        assertNotNull("the PDF is shown page by page", view);
        return view;
    }

    private static PdfReaderPagePictures.Picture<?> shown(PdfReaderActivity activity) {
        return (PdfReaderPagePictures.Picture<?>) field(field(activity, "pagesView"), "shown");
    }

    private static boolean isTurning(PdfReaderActivity activity) {
        Object view = field(activity, "pagesView");
        PdfReaderPaper paper = view == null ? null : (PdfReaderPaper) field(view, "paper");
        return paper != null && paper.isTurning();
    }

    private static int picturesKept(ActivityScenario<PdfReaderActivity> reader) {
        return read(reader, activity -> ((PdfReaderPagePictures<?>) field(pages(activity), "pictures")).count());
    }

    private static float number(ActivityScenario<PdfReaderActivity> reader, String name) {
        return read(reader, activity -> (Float) field(pages(activity), name));
    }

    private static boolean hasThread(String name) {
        for (Thread thread : Thread.getAllStackTraces().keySet()) {
            if (thread.isAlive() && thread.getName().equals(name)) return true;
        }
        return false;
    }

    private static Object field(Object owner, String name) {
        try {
            Field field = owner.getClass().getDeclaredField(name);
            field.setAccessible(true);
            return field.get(owner);
        } catch (ReflectiveOperationException failure) {
            throw new AssertionError(failure);
        }
    }

    private static Object call(Object owner, String name, Object... arguments) {
        try {
            for (java.lang.reflect.Method method : owner.getClass().getDeclaredMethods()) {
                if (!method.getName().equals(name) || method.getParameterCount() != arguments.length) continue;
                method.setAccessible(true);
                return method.invoke(owner, arguments);
            }
            throw new AssertionError("no " + name);
        } catch (ReflectiveOperationException failure) {
            throw new AssertionError(failure);
        }
    }

    private void startPageByPage() {
        PdfReaderViewMode.store(context).edit().putBoolean("pageByPage", true).commit();
    }

    private void language(String tag) {
        context.getSharedPreferences("pdfchef_language", Context.MODE_PRIVATE).edit().putString("tag", tag).commit();
    }

    private String shell(String command) throws IOException {
        try (ParcelFileDescriptor output = device.executeShellCommand(command);
             FileInputStream stream = new FileInputStream(output.getFileDescriptor())) {
            ByteArrayOutputStream text = new ByteArrayOutputStream();
            byte[] part = new byte[8192];
            for (int count = stream.read(part); count > 0; count = stream.read(part)) text.write(part, 0, count);
            return text.toString();
        }
    }

    /** The lines of `dumpsys meminfo` that pictures and the graphics chip's memory are in. */
    private String graphics() throws Exception {
        Runtime.getRuntime().gc();
        Thread.sleep(700);
        StringBuilder found = new StringBuilder();
        for (String line : shell("dumpsys meminfo " + context.getPackageName()).split("\n")) {
            String said = line.trim();
            if (said.startsWith("Native Heap:") || said.startsWith("Graphics:") || said.startsWith("TOTAL PSS:")
                    || said.startsWith("TextureView") || said.contains("Bitmap")) {
                found.append(said.replaceAll("\\s+", " ")).append("; ");
            }
        }
        return found.toString();
    }

    /* ------------------------------------------------------------- screenshots -- */

    /** Always without the status bar. A picture that cannot be taken never fails the test. */
    private void capture(ActivityScenario<PdfReaderActivity> reader, String name) {
        try {
            int bar = read(reader, activity -> {
                WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(activity.getWindow().getDecorView());
                return insets == null ? 0 : insets.getInsetsIgnoringVisibility(
                        WindowInsetsCompat.Type.statusBars()).top;
            });
            Bitmap screen = device.takeScreenshot();
            if (screen == null) throw new IOException("the system gave no screenshot");
            Bitmap cropped = Bitmap.createBitmap(screen, 0, bar, screen.getWidth(), screen.getHeight() - bar);
            File file = new File(outputDirectory(), name);
            try (FileOutputStream output = new FileOutputStream(file)) {
                cropped.compress(Bitmap.CompressFormat.PNG, 100, output);
            }
            Log.i(TAG, "saved " + file);
        } catch (Exception | AssertionError failure) {
            Log.w(TAG, "no screenshot " + name, failure);
        }
    }

    private static File outputDirectory() throws IOException {
        Bundle arguments = InstrumentationRegistry.getArguments();
        String requested = arguments.getString("additionalTestOutputDir");
        File directory = requested == null || requested.isEmpty()
                ? InstrumentationRegistry.getInstrumentation().getTargetContext().getExternalFilesDir(null)
                : new File(requested);
        if (directory == null || !(directory.isDirectory() || directory.mkdirs())) {
            throw new IOException("no folder for screenshots: " + directory);
        }
        return directory;
    }

    /* ---------------------------------------------------------------- test PDF -- */

    private static byte[] createPdf() throws Exception { return createPdf(PAGES); }

    /** A made-up booklet: Android draws the pages, PDFBox adds links, a turned and a cropped page and a bookmark. */
    private static byte[] createPdf(int count) throws Exception {
        PdfDocument pdf = new PdfDocument();
        byte[] pages;
        try (ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            for (int number = 1; number <= count; number++) {
                PdfDocument.Page page = pdf.startPage(new PdfDocument.PageInfo.Builder(595, 842, number).create());
                drawPage(page.getCanvas(), number);
                pdf.finishPage(page);
            }
            pdf.writeTo(output);
            pages = output.toByteArray();
        } finally {
            pdf.close();
        }
        PDFBoxResourceLoader.init(InstrumentationRegistry.getInstrumentation().getTargetContext());
        try (PDDocument document = PDDocument.load(pages); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            PDDocumentOutline outline = new PDDocumentOutline();
            document.getDocumentCatalog().setDocumentOutline(outline);
            PDOutlineItem item = new PDOutlineItem();
            item.setTitle("Breakfast");
            item.setDestination(document.getPage(0));
            outline.addLast(item);
            if (count >= PAGES) {
                document.getPage(TURNED_PAGE - 1).setRotation(90);
                document.getPage(CROPPED_PAGE - 1).setCropBox(new PDRectangle(100, 300, 400, 500));
                PDAnnotationLink inside = link(480, 80);
                PDPageFitDestination target = new PDPageFitDestination();
                target.setPage(document.getPage(7));
                inside.setDestination(target);
                document.getPage(0).getAnnotations().add(inside);
                PDAnnotationLink outside = link(260, 80);
                PDActionURI action = new PDActionURI();
                action.setURI(WEB_LINK);
                outside.setAction(action);
                document.getPage(0).getAnnotations().add(outside);
            }
            document.save(output);
            return output.toByteArray();
        }
    }

    /** A link around y 700 from the top of the page. */
    private static PDAnnotationLink link(float left, float width) {
        PDAnnotationLink link = new PDAnnotationLink();
        link.setRectangle(new PDRectangle(left, 842 - 715, width, 30));
        return link;
    }

    private static void drawPage(Canvas canvas, int number) {
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setColor(Color.rgb(0xB3, 0x2B, 0x2B));
        paint.setTypeface(Typeface.create(Typeface.SERIF, Typeface.BOLD));
        paint.setTextSize(30);
        canvas.drawText("The Small Kitchen", 56, 84, paint);
        paint.setTextSize(15);
        paint.setColor(Color.DKGRAY);
        canvas.drawText("Chapter " + number, 56, 110, paint);
        int[] tones = {Color.rgb(0xE9, 0xB4, 0x4C), Color.rgb(0x7C, 0x9A, 0x5E), Color.rgb(0x4B, 0x7B, 0x9B)};
        paint.setColor(tones[number % tones.length]);
        canvas.drawRect(56, 134, 539, 320, paint);
        paint.setColor(Color.WHITE);
        canvas.drawCircle(190 + number * 18, 227, 58, paint);
        paint.setColor(Color.rgb(0xD9, 0x6C, 0x3A));
        canvas.drawCircle(190 + number * 18, 227, 40, paint);
        paint.setColor(Color.rgb(0x26, 0x1F, 0x1E));
        paint.setTypeface(Typeface.SERIF);
        paint.setTextSize(13.5f);
        String[] lines = {
                "Warm the milk slowly and keep the lid off. Stir in the oats when",
                "the first bubbles rise, then lower the heat and wait. A pinch of",
                "salt goes in at the end, never before. Serve it in a deep bowl",
                "with fruit, a spoon of honey and something crisp on the top.",
        };
        for (int line = 0; line < 22; line++) {
            String text = lines[line % lines.length];
            if (number == SEARCHED_PAGE && line == 5) text = "Some like " + SEARCHED + " here, and more " + SEARCHED + " later.";
            canvas.drawText(text, 56, 350 + line * 20, paint);
        }
        canvas.drawText(String.valueOf(number), 292, 812, paint);
    }

    /** A PDF in the app's own storage. Closing it deletes it, also when the test failed. */
    private static final class StoredPdf implements AutoCloseable {
        private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        private final DocumentLifecycleCoordinator coordinator = ((PdfChefApplication)
                context.getApplicationContext()).getDocumentLifecycleCoordinator();
        private final DocumentLifecycleCoordinator.DocumentRecord record;

        StoredPdf(byte[] bytes) throws Exception {
            DocumentLifecycleCoordinator.WriteSession write = coordinator.beginWrite(
                    "The Small Kitchen.pdf", AndroidDocumentIngressPolicy.MIME_PDF);
            try {
                coordinator.appendWrite(write.sessionId(), bytes, () -> false);
                record = coordinator.finishWrite(write.sessionId(), () -> false);
            } catch (Exception failure) {
                coordinator.abortWrite(write.sessionId());
                throw failure;
            }
        }

        ActivityScenario<PdfReaderActivity> launch() throws Exception {
            return ActivityScenario.launch(PdfReaderLaunchContract.createIntent(
                    context, record.ref(), record.displayName()));
        }

        @Override public void close() throws Exception { coordinator.deleteOwnedDocument(record.ref()); }
    }
}
