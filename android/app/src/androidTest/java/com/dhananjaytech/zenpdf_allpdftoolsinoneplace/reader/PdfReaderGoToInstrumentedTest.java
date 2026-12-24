package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import static androidx.test.espresso.Espresso.onData;
import static androidx.test.espresso.Espresso.onView;
import static androidx.test.espresso.action.ViewActions.click;
import static androidx.test.espresso.action.ViewActions.replaceText;
import static androidx.test.espresso.assertion.ViewAssertions.doesNotExist;
import static androidx.test.espresso.assertion.ViewAssertions.matches;
import static androidx.test.espresso.matcher.RootMatchers.isDialog;
import static androidx.test.espresso.matcher.ViewMatchers.isClickable;
import static androidx.test.espresso.matcher.ViewMatchers.isDisplayed;
import static androidx.test.espresso.matcher.ViewMatchers.isNotClickable;
import static androidx.test.espresso.matcher.ViewMatchers.withContentDescription;
import static androidx.test.espresso.matcher.ViewMatchers.withId;
import static androidx.test.espresso.matcher.ViewMatchers.withText;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import android.app.Dialog;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Paint;
import android.graphics.pdf.PdfDocument;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.TextView;

import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.test.core.app.ActivityScenario;
import androidx.test.espresso.DataInteraction;
import androidx.test.espresso.ViewInteraction;
import androidx.test.espresso.matcher.BoundedMatcher;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.PdfChefApplication;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.R;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents.AndroidDocumentIngressPolicy;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents.DocumentLifecycleCoordinator;
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader;
import com.tom_roush.pdfbox.pdmodel.PDDocument;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.outline.PDDocumentOutline;
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.outline.PDOutlineItem;

import org.hamcrest.Description;
import org.hamcrest.Matcher;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.lang.reflect.Field;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Function;

/**
 * The reader's "Go to" card on a real screen: the page field, the PDF's bookmarks, the way back
 * after a jump, and the page a document opens on again.
 *
 * Every text is read from the Activity, which speaks the app's language and not always the phone's.
 */
@RunWith(AndroidJUnit4.class)
public final class PdfReaderGoToInstrumentedTest {
    private static final String TAG = "PdfReaderGoToTest";
    private static final int PAGE_COUNT = 24;
    private static final int BOOKMARK_COUNT = 6;
    /** "Summary" in Arabic, escaped so the source does not depend on an editor's text direction. */
    private static final String ARABIC_TITLE = "\u0627\u0644\u0645\u0644\u062E\u0635";

    private static final int OPEN_SECONDS = 30;
    private static final int OUTLINE_SECONDS = 20;
    private static final int JUMP_SECONDS = 15;
    private static final int CARD_SECONDS = 10;
    private static final int KEYBOARD_SECONDS = 5;
    private static final long POLL_MS = 100;
    /** Equal polls in a row before a view counts as still; long enough for a window animation. */
    private static final int STILL_POLLS = 6;

    @Test public void pageFieldJumpsRefusesAWrongPageAndOffersTheWayBackOnce() throws Exception {
        try (StoredPdf pdf = new StoredPdf(createPdf(PAGE_COUNT, true));
             ActivityScenario<PdfReaderActivity> scenario = pdf.launch()) {
            waitForReaderAt(scenario, 1, PAGE_COUNT, OPEN_SECONDS);
            // The card changes size when the bookmarks arrive, so they are waited for first.
            waitForBookmarks(scenario, BOOKMARK_COUNT);
            onView(withId(R.id.pdf_reader_page))
                    .check(matches(isDisplayed()))
                    .check(matches(isClickable()))
                    .check(matches(withText(pageLabel(scenario, 1, PAGE_COUNT))));

            openCard(scenario);
            inCard(withId(R.id.pdf_reader_go_to_field))
                    .check(matches(isDisplayed()))
                    .check(matches(withText(localNumber(scenario, 1))));
            openKeyboard(scenario);
            capture(scenario, "goto-01-card.png");

            submitPage(scenario, "99");
            inCard(withId(R.id.pdf_reader_go_to_error))
                    .check(matches(isDisplayed()))
                    .check(matches(withText(string(scenario, R.string.pdf_reader_go_to_range, PAGE_COUNT))));
            assertTrue("a page that does not exist must leave the card open", isCardOpen(scenario));
            waitForStillCard(scenario);
            capture(scenario, "goto-02-error.png");

            submitPage(scenario, "12");
            waitForReaderAt(scenario, 12, PAGE_COUNT, JUMP_SECONDS);
            capture(scenario, "goto-03-after-jump.png");

            String back = string(scenario, R.string.pdf_reader_go_to_back, 1);
            openCard(scenario);
            inCard(withText(back)).check(matches(isDisplayed()));
            capture(scenario, "goto-04-back-row.png");
            inCard(withText(back)).perform(click());
            waitForReaderAt(scenario, 1, PAGE_COUNT, JUMP_SECONDS);

            openCard(scenario);
            inCard(withId(R.id.pdf_reader_go_to_field)).check(matches(isDisplayed()));
            inCard(withText(back)).check(doesNotExist());
        }
    }

    @Test public void bookmarksAreListedLeadToTheirPageAndMarkTheCurrentOne() throws Exception {
        try (StoredPdf pdf = new StoredPdf(createPdf(PAGE_COUNT, true));
             ActivityScenario<PdfReaderActivity> scenario = pdf.launch()) {
            waitForReaderAt(scenario, 1, PAGE_COUNT, OPEN_SECONDS);
            waitForBookmarks(scenario, BOOKMARK_COUNT);

            openCard(scenario);
            inCard(withText(string(scenario, R.string.pdf_reader_bookmarks))).check(matches(isDisplayed()));
            capture(scenario, "goto-05-bookmarks.png");
            checkBookmark(scenario, "Introduction", 1);
            checkBookmark(scenario, "Timeline", 4);
            checkBookmark(scenario, "Milestones", 6);
            checkBookmark(scenario, "Budget", 12);
            checkBookmark(scenario, "Appendix", 20);
            checkBookmark(scenario, ARABIC_TITLE, 22);
            bookmarkRow("Introduction").check(matches(isCurrentBookmark(true)));
            bookmarkRow("Budget").check(matches(isCurrentBookmark(false)));

            bookmarkRow("Budget").perform(click());
            waitForReaderAt(scenario, 12, PAGE_COUNT, JUMP_SECONDS);

            openCard(scenario);
            bookmarkRow("Budget").check(matches(isCurrentBookmark(true)));
            bookmarkRow("Introduction").check(matches(isCurrentBookmark(false)));
        }
    }

    @Test public void sameDocumentOpensAgainOnThePageItWasLeftOn() throws Exception {
        try (StoredPdf pdf = new StoredPdf(createPdf(PAGE_COUNT, true))) {
            try (ActivityScenario<PdfReaderActivity> scenario = pdf.launch()) {
                waitForReaderAt(scenario, 1, PAGE_COUNT, OPEN_SECONDS);
                waitForBookmarks(scenario, BOOKMARK_COUNT);
                openCard(scenario);
                submitPage(scenario, "14");
                waitForReaderAt(scenario, 14, PAGE_COUNT, JUMP_SECONDS);
            }
            try (ActivityScenario<PdfReaderActivity> scenario = pdf.launch()) {
                waitForReaderAt(scenario, 14, PAGE_COUNT, OPEN_SECONDS);
                capture(scenario, "goto-06-reopened-on-page-14.png");
            }
        }
    }

    @Test public void withoutBookmarksOnlyTheFieldIsLeftAndOnOnePageNothing() throws Exception {
        try (StoredPdf pdf = new StoredPdf(createPdf(1, false));
             ActivityScenario<PdfReaderActivity> scenario = pdf.launch()) {
            waitForReaderAt(scenario, 1, 1, OPEN_SECONDS);
            waitForBookmarks(scenario, 0);
            onView(withId(R.id.pdf_reader_page))
                    .check(matches(isDisplayed()))
                    .check(matches(isNotClickable()));
        }
        try (StoredPdf pdf = new StoredPdf(createPdf(PAGE_COUNT, false));
             ActivityScenario<PdfReaderActivity> scenario = pdf.launch()) {
            waitForReaderAt(scenario, 1, PAGE_COUNT, OPEN_SECONDS);
            waitForBookmarks(scenario, 0);
            openCard(scenario);
            inCard(withId(R.id.pdf_reader_go_to_field)).check(matches(isDisplayed()));
            inCard(withText(string(scenario, R.string.pdf_reader_bookmarks))).check(doesNotExist());
        }
    }

    /* ---------------------------------------------------------------- card -- */

    private static void openCard(ActivityScenario<PdfReaderActivity> scenario) throws Exception {
        onView(withId(R.id.pdf_reader_page)).perform(click());
        waitForStillCard(scenario);
    }

    /** Types a page and presses Go, which moves when the keyboard or the error line comes or goes. */
    private static void submitPage(ActivityScenario<PdfReaderActivity> scenario, String page) throws Exception {
        inCard(withId(R.id.pdf_reader_go_to_field)).perform(replaceText(page));
        waitForStillCard(scenario);
        inCard(withId(R.id.pdf_reader_go_to_go)).perform(click());
    }

    /** The keyboard is wanted for the picture only, so a phone that shows none does not fail. */
    private static void openKeyboard(ActivityScenario<PdfReaderActivity> scenario) throws Exception {
        inCard(withId(R.id.pdf_reader_go_to_field)).perform(click());
        if (!waitUntil(KEYBOARD_SECONDS, () -> isKeyboardOpen(scenario))) Log.w(TAG, "no keyboard was shown");
        waitForStillCard(scenario);
    }

    private static ViewInteraction inCard(Matcher<View> view) {
        return onView(view).inRoot(isDialog());
    }

    private static DataInteraction bookmarkRow(String title) {
        return onData(isBookmark(title))
                .inAdapterView(withId(R.id.pdf_reader_go_to_list))
                .inRoot(isDialog());
    }

    private static void checkBookmark(ActivityScenario<PdfReaderActivity> scenario, String title, int page) {
        bookmarkRow(title)
                .check(matches(isDisplayed()))
                .check(matches(withContentDescription(
                        string(scenario, R.string.pdf_reader_bookmark, title, page))));
    }

    private static Matcher<Object> isBookmark(String title) {
        return new BoundedMatcher<Object, PdfReaderBookmarks.Bookmark>(PdfReaderBookmarks.Bookmark.class) {
            @Override protected boolean matchesSafely(PdfReaderBookmarks.Bookmark bookmark) {
                return title.equals(bookmark.title);
            }

            @Override public void describeTo(Description description) {
                description.appendText("bookmark ").appendValue(title);
            }
        };
    }

    /** The row tells only a screen reader that it is the current one, so that is what is asked. */
    private static Matcher<View> isCurrentBookmark(boolean expected) {
        return new BoundedMatcher<View, PdfReaderBookmarkRow>(PdfReaderBookmarkRow.class) {
            @Override protected boolean matchesSafely(PdfReaderBookmarkRow row) {
                AccessibilityNodeInfo info = row.createAccessibilityNodeInfo();
                return info != null && info.isSelected() == expected;
            }

            @Override public void describeTo(Description description) {
                description.appendText("bookmark row with current=").appendValue(expected);
            }
        };
    }

    /* ------------------------------------------------------------- waiting -- */

    /** Waits until the card is gone, the page line names the page, and the page is on the screen. */
    private static void waitForReaderAt(ActivityScenario<PdfReaderActivity> scenario, int page, int count,
            int seconds) throws Exception {
        String expected = pageLabel(scenario, page, count);
        int[] still = {0};
        boolean arrived = waitUntil(seconds, () -> {
            boolean there = !isCardOpen(scenario)
                    && expected.equals(shownPageLabel(scenario))
                    && isPageOnScreen(scenario, page);
            still[0] = there ? still[0] + 1 : 0;
            return still[0] >= STILL_POLLS;
        });
        if (arrived) return;
        assertEquals("page line", expected, shownPageLabel(scenario));
        fail("the reader did not settle on page " + page + "; card open: " + isCardOpen(scenario)
                + ", page on screen: " + isPageOnScreen(scenario, page));
    }

    /** The bookmarks are read in the background; an empty result is a result too. */
    private static void waitForBookmarks(ActivityScenario<PdfReaderActivity> scenario, int expected)
            throws Exception {
        if (!waitUntil(OUTLINE_SECONDS, () -> bookmarkCount(scenario) >= 0)) {
            fail("the bookmarks were not read");
        }
        assertEquals("bookmarks read from the PDF", expected, bookmarkCount(scenario));
    }

    /** A tap aimed at a card that still moves, with its window or the keyboard, can miss. */
    private static void waitForStillCard(ActivityScenario<PdfReaderActivity> scenario) throws Exception {
        String[] last = {null};
        int[] still = {0};
        boolean settled = waitUntil(CARD_SECONDS, () -> {
            String place = read(scenario, PdfReaderGoToInstrumentedTest::cardPlace);
            still[0] = place != null && place.equals(last[0]) ? still[0] + 1 : 0;
            last[0] = place;
            return still[0] >= STILL_POLLS;
        });
        if (!settled) fail("the card did not open and settle; last place: " + last[0]);
    }

    private static boolean waitUntil(int seconds, BooleanSupplier condition) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(seconds);
        while (System.nanoTime() < deadline) {
            if (condition.getAsBoolean()) return true;
            Thread.sleep(POLL_MS);
        }
        return condition.getAsBoolean();
    }

    /* ------------------------------------------------- state of the reader -- */

    /** Runs on the main thread and hands the answer back to the test. */
    private static <T> T read(ActivityScenario<PdfReaderActivity> scenario,
            Function<PdfReaderActivity, T> question) {
        AtomicReference<T> answer = new AtomicReference<>();
        scenario.onActivity(activity -> answer.set(question.apply(activity)));
        return answer.get();
    }

    private static String string(ActivityScenario<PdfReaderActivity> scenario, int id, Object... arguments) {
        return read(scenario, activity -> activity.getString(id, arguments));
    }

    private static String pageLabel(ActivityScenario<PdfReaderActivity> scenario, int page, int count) {
        return string(scenario, R.string.pdf_reader_page_of, page, count);
    }

    private static String localNumber(ActivityScenario<PdfReaderActivity> scenario, int value) {
        return read(scenario, activity -> String.format(
                activity.getResources().getConfiguration().getLocales().get(0), "%d", value));
    }

    private static String shownPageLabel(ActivityScenario<PdfReaderActivity> scenario) {
        return read(scenario, activity ->
                ((TextView) activity.findViewById(R.id.pdf_reader_page)).getText().toString());
    }

    private static boolean isCardOpen(ActivityScenario<PdfReaderActivity> scenario) {
        Boolean open = read(scenario, activity -> openCardOf(activity) != null);
        return open;
    }

    private static boolean isKeyboardOpen(ActivityScenario<PdfReaderActivity> scenario) {
        Boolean open = read(scenario, activity -> {
            Dialog card = openCardOf(activity);
            Window window = card == null ? null : card.getWindow();
            return window != null && isKeyboardOver(window);
        });
        return open;
    }

    private static boolean isPageOnScreen(ActivityScenario<PdfReaderActivity> scenario, int page) {
        Boolean onScreen = read(scenario, activity -> {
            androidx.pdf.view.PdfView view = (androidx.pdf.view.PdfView) field(activity, "pdfView");
            if (view == null || view.getGestureState() != androidx.pdf.view.PdfView.GESTURE_STATE_IDLE) {
                return false;
            }
            int first = view.getFirstVisiblePage();
            return page - 1 >= first && page - 1 < first + view.getVisiblePagesCount();
        });
        return onScreen;
    }

    /** The number of bookmarks, or -1 while they are not read yet. */
    private static int bookmarkCount(ActivityScenario<PdfReaderActivity> scenario) {
        Integer count = read(scenario, activity -> {
            PdfReaderOutline.Result outline = (PdfReaderOutline.Result) field(activity, "outline");
            return outline == null ? -1 : outline.bookmarks.size();
        });
        return count;
    }

    private static Dialog openCardOf(PdfReaderActivity activity) {
        Dialog card = (Dialog) field(activity, "goToDialog");
        return card != null && card.isShowing() ? card : null;
    }

    /** Where the Go button is and whether the keyboard is open, or null while the card is not drawn. */
    private static String cardPlace(PdfReaderActivity activity) {
        Dialog card = openCardOf(activity);
        Window window = card == null ? null : card.getWindow();
        View go = card == null ? null : card.findViewById(R.id.pdf_reader_go_to_go);
        if (window == null || go == null || !go.isLaidOut() || !window.getDecorView().hasWindowFocus()) {
            return null;
        }
        int[] place = new int[2];
        go.getLocationOnScreen(place);
        return place[0] + "," + place[1] + " keyboard=" + isKeyboardOver(window);
    }

    private static boolean isKeyboardOver(Window window) {
        WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(window.getDecorView());
        return insets != null && insets.isVisible(WindowInsetsCompat.Type.ime());
    }

    private static Object field(PdfReaderActivity activity, String name) {
        try {
            Field field = PdfReaderActivity.class.getDeclaredField(name);
            field.setAccessible(true);
            return field.get(activity);
        } catch (ReflectiveOperationException failure) {
            throw new AssertionError(failure);
        }
    }

    /* --------------------------------------------------------- screenshots -- */

    /**
     * Saves the screen for a person to look at, always without the status bar: on a real phone it
     * shows the owner's notifications. A picture that cannot be taken never fails the test.
     */
    private static void capture(ActivityScenario<PdfReaderActivity> scenario, String name) {
        try {
            Integer statusBar = read(scenario, PdfReaderGoToInstrumentedTest::statusBarHeight);
            Bitmap screen = InstrumentationRegistry.getInstrumentation().getUiAutomation().takeScreenshot();
            if (screen == null) throw new IOException("the system gave no screenshot");
            int top = statusBar > 0 ? statusBar : Math.round(screen.getHeight() * 0.08f);
            Bitmap cropped = Bitmap.createBitmap(screen, 0, top, screen.getWidth(), screen.getHeight() - top);
            File file = new File(outputDirectory(), name);
            try (FileOutputStream output = new FileOutputStream(file)) {
                if (!cropped.compress(Bitmap.CompressFormat.PNG, 100, output)) {
                    throw new IOException("the picture could not be written");
                }
            }
            Log.i(TAG, "saved " + file);
        } catch (Exception | AssertionError failure) {
            Log.w(TAG, "no screenshot " + name, failure);
        }
    }

    private static int statusBarHeight(PdfReaderActivity activity) {
        WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(activity.getWindow().getDecorView());
        return insets == null ? 0 : insets.getInsetsIgnoringVisibility(
                WindowInsetsCompat.Type.statusBars() | WindowInsetsCompat.Type.displayCutout()).top;
    }

    /** The folder the Android Gradle plugin copies to the computer, when it named one. */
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

    /* ------------------------------------------------------------ test PDF -- */

    /**
     * Android draws the pages, because PDFBox would first search the phone for fonts. PDFBox adds
     * the bookmarks, which Android cannot write.
     */
    private static byte[] createPdf(int pageCount, boolean withBookmarks) throws Exception {
        byte[] pages;
        PdfDocument pdf = new PdfDocument();
        try (ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            Paint paint = new Paint();
            paint.setTextSize(24f);
            for (int number = 1; number <= pageCount; number++) {
                PdfDocument.Page page = pdf.startPage(
                        new PdfDocument.PageInfo.Builder(600, 900, number).create());
                page.getCanvas().drawText("Go to test page " + number, 48, 90, paint);
                pdf.finishPage(page);
            }
            pdf.writeTo(output);
            pages = output.toByteArray();
        } finally {
            pdf.close();
        }
        return withBookmarks ? addBookmarks(pages) : pages;
    }

    private static byte[] addBookmarks(byte[] pages) throws Exception {
        PDFBoxResourceLoader.init(InstrumentationRegistry.getInstrumentation().getTargetContext());
        try (PDDocument document = PDDocument.load(pages);
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            PDDocumentOutline outline = new PDDocumentOutline();
            document.getDocumentCatalog().setDocumentOutline(outline);
            outline.addLast(bookmark(document, "Introduction", 1));
            PDOutlineItem timeline = bookmark(document, "Timeline", 4);
            outline.addLast(timeline);
            timeline.addLast(bookmark(document, "Milestones", 6));
            outline.addLast(bookmark(document, "Budget", 12));
            outline.addLast(bookmark(document, "Appendix", 20));
            outline.addLast(bookmark(document, ARABIC_TITLE, 22));
            document.save(output);
            return output.toByteArray();
        }
    }

    private static PDOutlineItem bookmark(PDDocument document, String title, int page) {
        PDOutlineItem item = new PDOutlineItem();
        item.setTitle(title);
        item.setDestination(document.getPage(page - 1));
        return item;
    }

    /** A PDF in the app's own storage. Closing it deletes it, also when the test failed. */
    private static final class StoredPdf implements AutoCloseable {
        private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        private final DocumentLifecycleCoordinator coordinator = ((PdfChefApplication)
                context.getApplicationContext()).getDocumentLifecycleCoordinator();
        private final DocumentLifecycleCoordinator.DocumentRecord record;

        StoredPdf(byte[] bytes) throws Exception {
            DocumentLifecycleCoordinator.WriteSession write = coordinator.beginWrite(
                    "Go to test.pdf", AndroidDocumentIngressPolicy.MIME_PDF);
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

        @Override public void close() throws Exception {
            coordinator.deleteOwnedDocument(record.ref());
        }
    }
}
