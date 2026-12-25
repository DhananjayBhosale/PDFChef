package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import android.annotation.SuppressLint;
import android.app.Dialog;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.print.PrintManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.PointF;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.util.SparseArray;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.TouchDelegate;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.inputmethod.EditorInfo;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.ImageButton;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.RadioGroup;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.AccessibilityDelegateCompat;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat;
import androidx.fragment.app.DialogFragment;
import androidx.fragment.app.Fragment;
import androidx.fragment.app.FragmentManager;
import androidx.lifecycle.Lifecycle;
import androidx.pdf.ExperimentalPdfApi;
import androidx.pdf.Highlight;
import androidx.pdf.PdfDocument;
import androidx.pdf.PdfPoint;
import androidx.pdf.PdfRect;
import androidx.pdf.view.PdfView;
import androidx.pdf.viewer.fragment.PdfViewerFragment;

import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.BuildConfig;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.PdfChefApplication;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.AppLanguage;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.R;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents.DocumentLifecycleCoordinator;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;

/**
 * The reader.
 *
 * It is handed one opaque ref and one safe display name and nothing else, and it
 * gives back one of two answers: the person closed it, or the person chose a
 * tool. No URI, path, provider address, byte, password or exception detail ever
 * leaves this class, and none of them is ever shown.
 *
 * The closed answer is installed as the result before anything else can go
 * wrong, so a finish the framework causes still reads as "closed" rather than
 * as a cancelled launch. The document is prepared off the main thread as a
 * private session, and that session is handed to the next instance across a
 * rotation instead of being re-staged from scratch.
 */
public final class PdfReaderActivity extends AppCompatActivity {

    private static final String FRAGMENT_TAG = "pdfchef.reader.fragment";
    private static final String STATE_PAGE = "pdfchef.reader.page";
    private static final String STATE_SEARCH = "pdfchef.reader.search";
    private static final String STATE_FAILED = "pdfchef.reader.failed";
    private static final String STATE_SIGNATURE_PRESENTED = "pdfchef.reader.signaturePresented";
    private static final String STATE_FULL_SCREEN = "pdfchef.reader.fullScreen";
    private static final long MESSAGE_VISIBLE_MS = 6000L;
    /** A pause in typing this long searches what has been typed so far. */
    private static final long SEARCH_TYPING_DELAY_MS = 450L;
    /** The Search action and the Enter key of one press arrive this close together. */
    private static final long SEARCH_KEY_REPEAT_MS = 300L;
    /** After this long a jump is over, and the page number follows the pages again. */
    private static final long JUMP_SETTLE_MS = 3000L;
    /** The times one jump may put its page back at the top of the screen. */
    private static final int JUMP_ALIGNMENTS = 4;
    private static final int TOUCH_TARGET_DP = 48;
    /** The bookmarks open with the current one this far down, so the one before it is in view. */
    private static final int CURRENT_BOOKMARK_OFFSET_DP = 104;
    /** The part of the screen the "Go to" card leaves free above it while the keyboard is closed. */
    private static final float GO_TO_FREE_SCREEN = 0.25f;
    /**
     * Highlight colours, the stock viewer's own: PdfView multiplies them onto the page, so the
     * text under them stays black. Every match is yellow; the current one is orange.
     */
    private static final int MATCH_COLOR = Color.rgb(0xFF, 0xFF, 0x00);
    private static final int CURRENT_MATCH_COLOR = Color.rgb(0xFF, 0x96, 0x32);

    /** A tool route and its name, translated with the same text as the web tool catalogue. */
    private static final class ReaderTool {
        final String path;
        final int name;

        ReaderTool(String path, int name) {
            this.path = path;
            this.name = name;
        }
    }

    private static final ReaderTool[] TOOLS = {
            new ReaderTool("/compress", R.string.pdf_reader_tool_compress),
            new ReaderTool("/merge", R.string.pdf_reader_tool_merge),
            new ReaderTool("/split", R.string.pdf_reader_tool_split),
            new ReaderTool("/edit", R.string.pdf_reader_tool_edit),
            new ReaderTool("/make-fillable", R.string.pdf_reader_tool_make_fillable),
            new ReaderTool("/sign", R.string.pdf_reader_tool_sign),
            new ReaderTool("/watermark", R.string.pdf_reader_tool_watermark),
            new ReaderTool("/protect", R.string.pdf_reader_tool_protect),
            new ReaderTool("/unlock", R.string.pdf_reader_tool_unlock),
            new ReaderTool("/delete-pages", R.string.pdf_reader_tool_delete_pages),
            new ReaderTool("/remove-blank-pages", R.string.pdf_reader_tool_remove_blank_pages),
            new ReaderTool("/page-numbers", R.string.pdf_reader_tool_page_numbers),
            new ReaderTool("/header-footer", R.string.pdf_reader_tool_header_footer),
            new ReaderTool("/reorder", R.string.pdf_reader_tool_reorder),
            new ReaderTool("/rotate", R.string.pdf_reader_tool_rotate),
            new ReaderTool("/crop", R.string.pdf_reader_tool_crop),
            new ReaderTool("/flatten", R.string.pdf_reader_tool_flatten),
            new ReaderTool("/extract", R.string.pdf_reader_tool_extract),
            new ReaderTool("/extract-images", R.string.pdf_reader_tool_extract_images),
            new ReaderTool("/pdf-to-jpg", R.string.pdf_reader_tool_pdf_to_jpg),
            new ReaderTool("/pdf-to-word", R.string.pdf_reader_tool_pdf_to_word),
            new ReaderTool("/ocr", R.string.pdf_reader_tool_ocr),
            new ReaderTool("/metadata", R.string.pdf_reader_tool_metadata),
            new ReaderTool("/remove-metadata", R.string.pdf_reader_tool_remove_metadata),
            new ReaderTool("/remove-annotations", R.string.pdf_reader_tool_remove_annotations),
            new ReaderTool("/sanitize", R.string.pdf_reader_tool_sanitize),
            new ReaderTool("/repair", R.string.pdf_reader_tool_repair),
            new ReaderTool("/compare", R.string.pdf_reader_tool_compare),
    };

    /** The one live session, carried across a configuration change rather than re-staged. */
    private static final class RetainedSession {
        private final PdfReaderDocumentSession session;
        private char[] password;
        /** Kept in memory only, so the bookmarks are read once per opened document. */
        @Nullable private final PdfReaderOutline.Result outline;
        private final int backPage;

        RetainedSession(PdfReaderDocumentSession session, char[] password,
                @Nullable PdfReaderOutline.Result outline, int backPage) {
            this.session = session;
            this.password = password;
            this.outline = outline;
            this.backPage = backPage;
        }

        char[] takePassword() {
            char[] value = password;
            password = null;
            return value;
        }
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    // A method reference, because a lambda body reading messageView here would be
    // an illegal forward reference to a field declared further down.
    private final Runnable hideMessage = this::hideMessageBanner;
    private final Runnable searchAsTyped = this::runSearch;
    private final Runnable endJump = this::followViewport;

    private ExecutorService executor;
    private DocumentLifecycleCoordinator coordinator;
    private PdfReaderActions actions;
    private PdfReaderDocumentSession session;
    private PdfView pdfView;
    /** "Page by page" lies over the viewer while it is on; null while the PDF scrolls. */
    @Nullable private PdfReaderPagesView pagesView;

    private String ref;
    private String displayName;

    private View topBar;
    private View barRule;
    private View searchBar;
    private View contentContainer;
    private View loadingView;
    private View errorView;
    private TextView titleView;
    private TextView pageView;
    private TextView messageView;
    private ImageButton searchButton;
    private ImageButton shareButton;
    private ImageButton saveButton;
    private ImageButton toolsButton;

    private Dialog toolsDialog;
    private Dialog goToDialog;
    /** The open card's list, for bookmarks that arrive while it is open. */
    @Nullable private ListView goToList;
    @Nullable private PdfReaderOutline.Request outlineRequest;
    /** This document's bookmarks, or null until they are read; dropped with the session. */
    @Nullable private PdfReaderOutline.Result outline;
    /** The page the last jump left, or 0 when there is no way back to offer. */
    private int backPage;
    /** This document's key in the memory of reading places, or null while its place is not kept. */
    @Nullable private String placeKey;
    private AlertDialog signatureDialog;
    private AlertDialog passwordDialog;
    private boolean passwordPromptPending;
    private boolean viewerNeedsAttach;
    private EditText searchInput;
    private TextView searchCount;
    private ImageButton searchPreviousButton;
    private ImageButton searchNextButton;
    private Future<?> searchTask;
    private int searchGeneration;
    private List<PdfReaderSearchEngine.Match> searchMatches = java.util.Collections.emptyList();
    private int searchResultIndex;
    private boolean searchTruncated;
    /** The query the shown matches belong to, or null while none are shown. */
    @Nullable private String searchedQuery;
    private boolean fullScreen;
    private int tapGeneration;
    private long lastSearchKeyAt;
    /** Internal links the viewer leaves out, read on demand; closed with the session. */
    @Nullable private PdfReaderLinkIndex linkIndex;
    /** When this document started opening and when its copy was staged (debug timing only). */
    private long openStartedAt;
    private long stagedAt;
    private GestureDetector tapDetector;
    private boolean sharePending;
    private boolean savePending;
    private boolean signaturePending;
    private boolean verifySignaturesOnLoad;
    private boolean signatureVerificationPresented;
    private char[] documentPassword;
    private char[] verifiedCopyPassword;
    private char[] pendingDocumentPassword;
    private boolean retainedPasswordAttempted;
    private boolean resultSent;
    private boolean preparing;
    /** A prepare or a load already failed, so a rotation must not silently re-copy. */
    private boolean failed;
    private boolean searchActive;
    /**
     * The 1-based page a restore still owes, or 0 when the viewport is the truth.
     *
     * The viewer reports load success before it hands the document to its own
     * view, so a page-one viewport report arrives after the restore is issued.
     * The target is therefore held until the viewport actually reaches it, not
     * merely until the scroll has been asked for.
     */
    private int pendingPageTarget;
    private boolean pendingRestoreIssued;
    /** How often the running jump may still align its page; 0 for a restore. */
    private int jumpAlignmentsLeft;
    private int pageCount;
    private int currentPage = 1;
    private int bottomInset;

    private boolean basePaddingCaptured;
    private int barLeft;
    private int barTop;
    private int barRight;
    private int contentBottom;
    private int errorLeft;
    private int errorRight;
    private int errorBottom;
    private int messageBottom;

    /** The reader speaks the app's language, which can differ from the phone's; see AppLanguage. */
    @Override
    protected void attachBaseContext(Context base) {
        super.attachBaseContext(AppLanguage.wrap(base));
    }

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        setTheme(R.style.PdfReaderTheme);
        // We restore only the small state below and always build a fresh viewer. Restoring the
        // old fragment/view hierarchy first wastes Binder space and can restore a stale URI.
        super.onCreate(null);

        Intent intent = getIntent();
        String requestedRef = intent == null ? null : intent.getStringExtra(PdfReaderLaunchContract.EXTRA_REF);
        String requestedName = intent == null
                ? null : intent.getStringExtra(PdfReaderLaunchContract.EXTRA_DISPLAY_NAME);
        try {
            verifySignaturesOnLoad = PdfReaderLaunchContract.requestsSignatureVerification(intent);
        } catch (PdfReaderLaunchContract.Failure invalidRequest) {
            finishClosed();
            return;
        }
        if (!PdfReaderLaunchContract.isCanonicalRef(requestedRef)
                || !PdfReaderLaunchContract.isSafeDisplayName(requestedName)) {
            // Fail closed. Nothing is said about why, because nothing about the
            // request is the person's business or the caller's to learn.
            finishClosed();
            return;
        }
        ref = requestedRef;
        displayName = requestedName;

        // The default answer, installed before anything can go wrong. A finish
        // the framework causes is still a close, never a cancelled launch. Only
        // an allowlisted tool choice overwrites it.
        setResult(RESULT_OK, PdfReaderLaunchContract.closedResultIntent());

        if (savedInstanceState != null) {
            currentPage = Math.max(savedInstanceState.getInt(STATE_PAGE, 1), 1);
            searchActive = savedInstanceState.getBoolean(STATE_SEARCH, false);
            failed = savedInstanceState.getBoolean(STATE_FAILED, false);
            signatureVerificationPresented = savedInstanceState.getBoolean(
                    STATE_SIGNATURE_PRESENTED, false);
            fullScreen = savedInstanceState.getBoolean(STATE_FULL_SCREEN, false);
        }

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        setContentView(R.layout.pdf_reader_activity);
        bindViews();
        applyInsets();
        applyBarAppearance(getWindow());

        coordinator = ((PdfChefApplication) getApplicationContext()).getDocumentLifecycleCoordinator();
        actions = new PdfReaderActions(this, coordinator);
        executor = Executors.newSingleThreadExecutor();

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                // Back belongs to search first, then to full screen. Leaving the reader is last.
                if (isSearchActive()) {
                    setSearchActive(false);
                    return;
                }
                if (fullScreen) {
                    setFullScreen(false);
                    return;
                }
                finishClosed();
            }
        });

        // The fragment is always fresh: the viewer will not reload a URI it has
        // already seen, so a restored one could never be pointed anywhere.
        Fragment restored = getSupportFragmentManager().findFragmentByTag(FRAGMENT_TAG);
        if (restored != null) {
            getSupportFragmentManager().beginTransaction().remove(restored).commitNowAllowingStateLoss();
        }

        Object carried = getLastCustomNonConfigurationInstance();
        if (carried instanceof RetainedSession) {
            RetainedSession retained = (RetainedSession) carried;
            session = retained.session;
            documentPassword = retained.takePassword();
            outline = retained.outline;
            backPage = retained.backPage;
        }

        if (session != null) {
            attachViewer(session);
        } else if (failed) {
            // This document already failed once. Rotating is not a retry, so the
            // error stays put and Retry remains the only thing that re-stages it.
            showError();
        } else {
            // A rotation that interrupted preparation gets one more attempt, and
            // the page it was already on is kept for that attempt.
            prepareDocument();
        }
    }

    private void bindViews() {
        topBar = findViewById(R.id.pdf_reader_top_bar);
        barRule = findViewById(R.id.pdf_reader_bar_rule);
        contentContainer = findViewById(R.id.pdf_reader_container);
        loadingView = findViewById(R.id.pdf_reader_loading);
        errorView = findViewById(R.id.pdf_reader_error);
        titleView = findViewById(R.id.pdf_reader_title);
        pageView = findViewById(R.id.pdf_reader_page);
        messageView = findViewById(R.id.pdf_reader_message);
        searchButton = findViewById(R.id.pdf_reader_search);
        shareButton = findViewById(R.id.pdf_reader_share);
        saveButton = findViewById(R.id.pdf_reader_save);
        toolsButton = findViewById(R.id.pdf_reader_tools);

        titleView.setText(displayName);
        findViewById(R.id.pdf_reader_back).setOnClickListener(view -> {
            if (isSearchActive()) {
                setSearchActive(false);
                return;
            }
            finishClosed();
        });
        searchButton.setOnClickListener(view -> setSearchActive(!isSearchActive()));
        shareButton.setOnClickListener(view -> share());
        saveButton.setOnClickListener(view -> save());
        toolsButton.setOnClickListener(view -> showTools());
        findViewById(R.id.pdf_reader_retry).setOnClickListener(view -> retry());
        findViewById(R.id.pdf_reader_close).setOnClickListener(view -> finishClosed());
        bindSearchBar();
        bindPageButton();
        tapDetector = new GestureDetector(this, new GestureDetector.SimpleOnGestureListener() {
            @Override
            public boolean onSingleTapConfirmed(@NonNull MotionEvent event) {
                return onPageTapped(event);
            }
        });
        setActionsEnabled(false);
        updatePageLabel();
    }

    /**
     * System bars are added to the padding the layout already asked for, so the
     * top bar keeps its 4dp sides and the error screen its 24dp ones. Only the
     * bar and cutout insets are removed before dispatch: the keyboard inset is
     * passed through untouched so the viewer's own search field can resize.
     */
    private void applyInsets() {
        View root = findViewById(R.id.pdf_reader_root);
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, windowInsets) -> {
            if (!basePaddingCaptured) {
                barLeft = topBar.getPaddingLeft();
                barTop = topBar.getPaddingTop();
                barRight = topBar.getPaddingRight();
                contentBottom = contentContainer.getPaddingBottom();
                errorLeft = errorView.getPaddingLeft();
                errorRight = errorView.getPaddingRight();
                errorBottom = errorView.getPaddingBottom();
                messageBottom = messageView.getPaddingBottom();
                basePaddingCaptured = true;
            }

            Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            bottomInset = bars.bottom;

            topBar.setPadding(barLeft + bars.left, barTop + bars.top, barRight + bars.right,
                    topBar.getPaddingBottom());
            searchBar.setPadding(barLeft + bars.left, barTop + bars.top, barRight + bars.right,
                    searchBar.getPaddingBottom());
            contentContainer.setPadding(bars.left, 0, bars.right, contentBottom + bars.bottom);
            errorView.setPadding(errorLeft + bars.left, 0, errorRight + bars.right, errorBottom + bars.bottom);
            messageView.setPadding(messageView.getPaddingLeft(), messageView.getPaddingTop(),
                    messageView.getPaddingRight(), messageBottom + bars.bottom);

            return new WindowInsetsCompat.Builder(windowInsets)
                    .setInsets(
                            WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout(),
                            Insets.NONE)
                    .build();
        });
    }

    /** Status and navigation icons follow the theme the reader is actually drawn in. */
    private void applyBarAppearance(@NonNull Window window) {
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(!night);
        controller.setAppearanceLightNavigationBars(!night);
    }

    /* ------------------------------------------------------------ document -- */

    private void prepareDocument() {
        if (preparing) return;
        preparing = true;
        failed = false;
        openStartedAt = android.os.SystemClock.elapsedRealtime();
        showLoading();
        final String requestedRef = ref;
        final String requestedName = displayName;
        executor.execute(() -> {
            PdfReaderDocumentSession staged = null;
            try {
                staged = coordinator.prepareReader(requestedRef, requestedName);
            } catch (Throwable ignored) {
                // The reason stays here. The screen says only what the person can act on.
            }
            final PdfReaderDocumentSession result = staged;
            main.post(() -> {
                preparing = false;
                if (isFinishing() || isDestroyed()) {
                    if (result != null) result.close();
                    return;
                }
                if (result == null) {
                    showError();
                    return;
                }
                stagedAt = android.os.SystemClock.elapsedRealtime();
                // Back on the page this document was left on earlier. A page restored from saved
                // state is newer, and the reader's launch request has no page of its own.
                if (currentPage <= 1) {
                    currentPage = Math.max(1, PdfReaderPlaces.recall(
                            PdfReaderPlaces.key(result.ref(), result.sizeBytes())));
                }
                attachViewer(result);
            });
        });
    }

    private void attachViewer(@NonNull PdfReaderDocumentSession staged) {
        if (session != null && session != staged) {
            closeLinkIndex();
            dropOutline();
            session.close();
        }
        session = staged;
        if (!canShowReaderUi()) {
            viewerNeedsAttach = true;
            return;
        }
        viewerNeedsAttach = false;
        closePages();
        pageCount = 0;
        pdfView = null;
        placeKey = null;
        main.removeCallbacks(endJump);
        jumpAlignmentsLeft = 0;
        // A fresh viewer starts at page one and says so before the saved page can
        // be reached. Until it is, those reports must not overwrite it.
        pendingPageTarget = currentPage > 1 ? currentPage : 0;
        pendingRestoreIssued = false;
        updatePageLabel();

        ReaderFragment fragment = new ReaderFragment();
        getSupportFragmentManager()
                .beginTransaction()
                .replace(R.id.pdf_reader_container, fragment, FRAGMENT_TAG)
                .commitNowAllowingStateLoss();
        fragment.setDocumentUri(staged.documentUri());
    }

    private void removeViewer() {
        // Detach the callback target first: SDK layout/viewport callbacks during teardown must
        // not change the page we are about to save or mark a replacement document as loaded.
        closePages();
        pdfView = null;
        Fragment current = getSupportFragmentManager().findFragmentByTag(FRAGMENT_TAG);
        if (current != null) {
            getSupportFragmentManager().beginTransaction().remove(current).commitNowAllowingStateLoss();
        }
    }

    private void closeSession() {
        closeLinkIndex();
        dropOutline();
        if (session != null) {
            session.close();
            session = null;
        }
    }

    private void retry() {
        removeViewer();
        closeSession();
        clearPasswords();
        prepareDocument();
    }

    void onDocumentLoaded(@NonNull PdfView view, int pages) {
        if (view != pdfView) return;
        if (pendingDocumentPassword != null) {
            clearPassword(documentPassword);
            documentPassword = pendingDocumentPassword;
            pendingDocumentPassword = null;
            retainedPasswordAttempted = false;
        }
        pageCount = Math.max(pages, 0);
        if (currentPage < 1 || currentPage > pageCount) currentPage = 1;
        keepReadingPlace();
        if (BuildConfig.DEBUG && openStartedAt > 0) {
            long now = android.os.SystemClock.elapsedRealtime();
            android.util.Log.d("PdfChefReader", "opened " + pageCount + " pages in "
                    + (now - openStartedAt) + " ms (copy " + (stagedAt - openStartedAt) + " ms, load "
                    + (now - stagedAt) + " ms)");
            openStartedAt = 0;
        }
        // The viewer gets the document only after this call returns.
        setViewerHidden(readsPageByPage());
        main.post(this::applyReadingView);
        showViewer();
        updatePageLabel();
        // The page the person was on, and the search they had open, survive the
        // rotation that rebuilt this fragment.
        schedulePendingPageRestore();
        if (searchActive) {
            setSearchActive(true);
            applySearchHighlights();
        } else if (fullScreen) {
            setFullScreen(true);
        }
        hideToolbox();
        readOutline();
        if (verifySignaturesOnLoad && !signatureVerificationPresented) {
            main.post(this::verifyDigitalSignatures);
        }
    }

    void onDocumentFailed() {
        // A snapshot that could not be read is not worth keeping staged.
        clearPassword(pendingDocumentPassword);
        pendingDocumentPassword = null;
        removeViewer();
        closeSession();
        showError();
    }

    void onPdfViewReady(@NonNull PdfView view) {
        pdfView = view;
        hideToolbox();
    }

    void requestDocumentPassword(@NonNull ReaderFragment fragment) {
        if (!canShowReaderUi()) {
            passwordPromptPending = true;
            return;
        }
        passwordPromptPending = false;
        if (documentPassword != null && !retainedPasswordAttempted) {
            retainedPasswordAttempted = true;
            fragment.submitPassword(new String(documentPassword));
            return;
        }
        boolean previousPasswordFailed = pendingDocumentPassword != null || documentPassword != null;
        clearPassword(documentPassword);
        clearPassword(pendingDocumentPassword);
        documentPassword = null;
        pendingDocumentPassword = null;
        dismissPasswordDialog();

        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        input.setHint(R.string.pdf_reader_password_hint);
        input.setContentDescription(getString(R.string.pdf_reader_password_description));

        passwordDialog = new AlertDialog.Builder(this)
                .setTitle(R.string.pdf_reader_password_title)
                .setMessage(previousPasswordFailed
                        ? R.string.pdf_reader_password_incorrect
                        : R.string.pdf_reader_password_body)
                .setView(input)
                .setPositiveButton(R.string.pdf_reader_password_open, (dialog, which) -> {
                    String submitted = input.getText().toString();
                    pendingDocumentPassword = submitted.toCharArray();
                    input.getText().clear();
                    fragment.submitPassword(submitted);
                })
                // Choosing not to enter the password closes the reader. Handing the cancel to the
                // viewer made it fail the load, which showed "could not be opened" for a file
                // that is fine.
                .setNegativeButton(android.R.string.cancel, (dialog, which) -> finishClosed())
                .setOnCancelListener(dialog -> finishClosed())
                .create();
        passwordDialog.setCanceledOnTouchOutside(false);
        passwordDialog.setOnShowListener(dialog -> input.requestFocus());
        passwordDialog.show();
    }

    private void dismissPasswordDialog() {
        if (passwordDialog != null) {
            passwordDialog.dismiss();
            passwordDialog = null;
        }
    }

    private void clearPasswords() {
        clearPassword(documentPassword);
        clearPassword(pendingDocumentPassword);
        documentPassword = null;
        pendingDocumentPassword = null;
    }

    private static void clearPassword(@Nullable char[] password) {
        if (password != null) Arrays.fill(password, '\0');
    }

    /**
     * The viewer reports load success before it assigns the document to its
     * own view. Posting one main-thread turn lets that assignment create the
     * page layout before the restore is attempted.
     */
    private void schedulePendingPageRestore() {
        if (pendingPageTarget <= 0 || pendingRestoreIssued) return;
        if (pdfView == null || pageCount <= 0) return;
        if (pendingPageTarget > pageCount) {
            pendingPageTarget = 0;
            return;
        }
        PdfView view = pdfView;
        int target = pendingPageTarget;
        view.post(() -> restorePendingPage(view, target));
    }

    private void restorePendingPage(@NonNull PdfView view, int target) {
        if (view != pdfView || isFinishing() || isDestroyed()) return;
        if (pendingPageTarget != target || pendingRestoreIssued) return;
        if (target < 1 || target > pageCount) {
            pendingPageTarget = 0;
            return;
        }

        // scrollToPage can synchronously report the destination, so the issued
        // flag must be visible during the call. A failed call gives tracking
        // straight back to the live viewport instead of freezing or crashing.
        pendingRestoreIssued = true;
        try {
            view.scrollToPage(target - 1);
        } catch (IllegalStateException notReady) {
            pendingRestoreIssued = false;
            if (BuildConfig.DEBUG) throw notReady;
            pendingPageTarget = 0;
        }
    }

    void onPageChanged(@NonNull PdfView view, int firstVisiblePage) {
        // While pages are turned, the scroll under them is not where the person is.
        if (view != pdfView || pagesView != null) return;
        int page = firstVisiblePage + 1;
        if (page < 1) return;
        if (pendingPageTarget > 0) {
            // Before the scroll is issued every report is the viewer's opening
            // position; after it, the pages it passes on the way are not where
            // the person is either. Only arrival at the target hands tracking
            // back, so a restore can never be erased by its own journey.
            if (!pendingRestoreIssued || page < pendingPageTarget) {
                realignJump(view);
                return;
            }
            followViewport();
        }
        if (page == currentPage) return;
        currentPage = page;
        updatePageLabel();
        rememberPlace();
    }

    /** Hands the page number back to the viewport, once a restore or a jump has been issued. */
    private void followViewport() {
        if (!pendingRestoreIssued) return;
        pendingPageTarget = 0;
        pendingRestoreIssued = false;
        jumpAlignmentsLeft = 0;
    }

    private void updatePageLabel() {
        if (pageView == null) return;
        if (pageCount <= 0) {
            pageView.setText(R.string.pdf_reader_page_unknown);
            pageView.setContentDescription(null);
            setPageButtonEnabled(false);
            return;
        }
        String label = getString(R.string.pdf_reader_page_of, currentPage, pageCount);
        pageView.setText(label);
        // One page and no bookmarks: there is nowhere to go, so the line stays plain text.
        boolean canGoTo = pageCount > 1 || !bookmarks().isEmpty();
        pageView.setContentDescription(canGoTo ? getString(R.string.pdf_reader_go_to_open, label) : null);
        setPageButtonEnabled(canGoTo);
    }

    /* --------------------------------------------------------------- go to -- */

    private void bindPageButton() {
        pageView.setOnClickListener(view -> showGoTo());
        ViewCompat.setAccessibilityDelegate(pageView, new AccessibilityDelegateCompat() {
            @Override
            public void onInitializeAccessibilityNodeInfo(@NonNull View host,
                    @NonNull AccessibilityNodeInfoCompat info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                if (host.isClickable()) info.setClassName(Button.class.getName());
            }
        });
        topBar.addOnLayoutChangeListener((view, left, top, right, bottom,
                oldLeft, oldTop, oldRight, oldBottom) -> updatePageTouchArea());
        setPageButtonEnabled(false);
    }

    private void setPageButtonEnabled(boolean enabled) {
        boolean marked = pageView.getCompoundDrawablesRelative()[2] != null;
        pageView.setClickable(enabled);
        pageView.setFocusable(enabled);
        if (marked == enabled) return;
        Drawable chevron = null;
        if (enabled) {
            chevron = getDrawable(R.drawable.pdf_reader_ic_down).mutate();
            chevron.setTint(getColor(R.color.pdf_reader_text_secondary));
            // Sized from the text, so it grows with the font.
            int size = Math.round(pageView.getTextSize() * 1.25f);
            chevron.setBounds(0, 0, size, size);
        }
        pageView.setCompoundDrawablesRelative(null, null, chevron, null);
        updatePageTouchArea();
    }

    /**
     * The page line is one small line of text. Touches on the document name above it, which does
     * nothing itself, count for it too, so the target is 48dp high without a taller bar.
     */
    private void updatePageTouchArea() {
        if (!pageView.isClickable() || pageView.getWidth() == 0) {
            topBar.setTouchDelegate(null);
            return;
        }
        int minimum = dp(TOUCH_TARGET_DP);
        Rect area = new Rect(0, 0, pageView.getWidth(), pageView.getHeight());
        ((ViewGroup) topBar).offsetDescendantRectToMyCoords(pageView, area);
        area.bottom = Math.max(area.bottom, topBar.getHeight());
        area.top = Math.min(area.top, area.bottom - minimum);
        if (area.width() < minimum) area.inset((area.width() - minimum) / 2, 0);
        topBar.setTouchDelegate(new TouchDelegate(area, pageView));
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @NonNull
    private List<PdfReaderBookmarks.Bookmark> bookmarks() {
        return outline == null ? java.util.Collections.emptyList() : outline.bookmarks;
    }

    /** Once per opened document, in the background; the reader does not wait for it. */
    private void readOutline() {
        if (outline != null || outlineRequest != null || session == null) return;
        char[] password = documentPassword == null ? null : documentPassword.clone();
        try {
            outlineRequest = PdfReaderOutline.read(this, session.snapshotForVerification(),
                    session.sizeBytes(), password, pageCount, this::onOutlineRead);
        } catch (IllegalStateException closed) {
            clearPassword(password);
        }
    }

    private void onOutlineRead(@NonNull PdfReaderOutline.Result result) {
        outlineRequest = null;
        if (isFinishing() || isDestroyed()) return;
        outline = result;
        if (result.encrypted && placeKey != null) {
            // It opened without a password but is protected all the same: no place is kept.
            PdfReaderPlaces.forget(placeKey);
            placeKey = null;
        }
        updatePageLabel();
        if (goToList != null) showBookmarks(goToList);
    }

    private void dropOutline() {
        cancelOutlineRequest();
        outline = null;
        backPage = 0;
        dismissGoTo();
    }

    private void cancelOutlineRequest() {
        if (outlineRequest != null) {
            outlineRequest.cancel();
            outlineRequest = null;
        }
    }

    /** From here on this document's page is remembered, unless it is protected with a password. */
    private void keepReadingPlace() {
        placeKey = null;
        if (session == null) return;
        String key = PdfReaderPlaces.key(session.ref(), session.sizeBytes());
        if (documentPassword != null || (outline != null && outline.encrypted)) {
            PdfReaderPlaces.forget(key);
            return;
        }
        placeKey = key;
        rememberPlace();
    }

    private void rememberPlace() {
        if (placeKey != null) PdfReaderPlaces.remember(placeKey, currentPage);
    }

    /**
     * The card opened by the page line: a page number to type, the way back after a jump, and the
     * PDF's own bookmarks when it has them.
     */
    private void showGoTo() {
        if (goToDialog != null && goToDialog.isShowing()) return;
        if (pdfView == null || pageCount <= 0 || isFinishing()
                || contentContainer.getVisibility() != View.VISIBLE) return;

        View screen = LayoutInflater.from(this).inflate(R.layout.pdf_reader_go_to_sheet, null, false);
        View card = screen.findViewById(R.id.pdf_reader_go_to_card);
        EditText field = screen.findViewById(R.id.pdf_reader_go_to_field);
        TextView count = screen.findViewById(R.id.pdf_reader_go_to_count);
        TextView error = screen.findViewById(R.id.pdf_reader_go_to_error);
        ListView list = screen.findViewById(R.id.pdf_reader_go_to_list);

        count.setText(getString(R.string.pdf_reader_go_to_of, pageCount));
        bindGoToField(field, error);
        screen.findViewById(R.id.pdf_reader_go_to_go).setOnClickListener(view -> submitGoTo(field, error));
        bindViewSwitch(screen.findViewById(R.id.pdf_reader_view_switch));
        screen.setOnClickListener(view -> dismissGoTo());
        // A tap inside the card is not a tap beside it.
        card.setOnTouchListener((view, event) -> true);

        if (backPage > 0 && backPage <= pageCount && backPage != currentPage) {
            TextView back = (TextView) LayoutInflater.from(this)
                    .inflate(R.layout.pdf_reader_tool_row, list, false);
            back.setText(getString(R.string.pdf_reader_go_to_back, backPage));
            // The list handles its rows, this one included.
            back.setBackground(null);
            back.setClickable(false);
            back.setFocusable(false);
            list.addHeaderView(back, backPage, true);
            list.setAdapter(new BookmarkAdapter(java.util.Collections.emptyList(), -1));
            list.setVisibility(View.VISIBLE);
        }
        list.setOnItemClickListener((parent, view, position, id) -> {
            Object item = parent.getItemAtPosition(position);
            if (item instanceof PdfReaderBookmarks.Bookmark) {
                leapTo(((PdfReaderBookmarks.Bookmark) item).page);
            } else if (item instanceof Integer) {
                int page = (Integer) item;
                dismissGoTo();
                backPage = 0;
                goToPage(page);
            }
        });
        showBookmarks(list);
        keepCardClearOfBars(screen, card);

        Dialog dialog = new Dialog(this, R.style.PdfReaderGoToDialog);
        dialog.setContentView(screen);
        // Not drawn; a screen reader says it when the card opens.
        dialog.setTitle(R.string.pdf_reader_go_to);
        dialog.setOnDismissListener(closed -> onGoToDismissed(dialog));
        Window window = dialog.getWindow();
        if (window != null) {
            window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT);
            WindowCompat.setDecorFitsSystemWindows(window, false);
            applyBarAppearance(window);
            // With bookmarks the list is what is wanted first, so the keyboard waits for a tap on
            // the field instead of covering it.
            window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                    | (bookmarks().isEmpty()
                    ? WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE
                    : WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN));
        }
        goToDialog = dialog;
        goToList = list;
        field.requestFocus();
        dialog.show();
        field.post(() -> moveScreenReaderTo(field));
    }

    private void bindGoToField(@NonNull EditText field, @NonNull TextView error) {
        field.setText(localNumber(currentPage));
        ViewCompat.setAccessibilityDelegate(field, new AccessibilityDelegateCompat() {
            @Override
            public void onInitializeAccessibilityNodeInfo(@NonNull View host,
                    @NonNull AccessibilityNodeInfoCompat info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                info.setHintText(getString(R.string.pdf_reader_go_to));
            }
        });
        field.setOnEditorActionListener((view, actionId, event) -> {
            if (actionId != EditorInfo.IME_ACTION_GO && actionId != EditorInfo.IME_ACTION_DONE) {
                if (event == null || event.getKeyCode() != KeyEvent.KEYCODE_ENTER) return false;
                // A keyboard's Enter arrives as down and up. One press acts once.
                if (event.getAction() != KeyEvent.ACTION_DOWN || event.getRepeatCount() > 0) return true;
            }
            submitGoTo(field, error);
            return true;
        });
        field.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int before, int after) { }
            @Override public void onTextChanged(CharSequence s, int start, int before, int after) { }
            @Override public void afterTextChanged(android.text.Editable s) {
                error.setVisibility(View.GONE);
            }
        });
    }

    private void submitGoTo(@NonNull EditText field, @NonNull TextView error) {
        int page = PdfReaderBookmarks.parsePage(field.getText().toString(), pageCount);
        if (page > 0) {
            leapTo(page);
            return;
        }
        String range = getString(R.string.pdf_reader_go_to_range, pageCount);
        error.setText(range);
        error.setVisibility(View.VISIBLE);
        error.announceForAccessibility(range);
        field.requestFocus();
        field.selectAll();
    }

    /** Fills the open card's list. Does nothing for a PDF without bookmarks. */
    private void showBookmarks(@NonNull ListView list) {
        List<PdfReaderBookmarks.Bookmark> bookmarks = bookmarks();
        if (bookmarks.isEmpty()) return;
        boolean hasBackRow = list.getHeaderViewsCount() > 0;
        list.addHeaderView(LayoutInflater.from(this)
                .inflate(R.layout.pdf_reader_bookmarks_heading, list, false), null, false);
        int current = PdfReaderBookmarks.currentIndex(bookmarks, currentPage);
        list.setAdapter(new BookmarkAdapter(bookmarks, current));
        list.setVisibility(View.VISIBLE);
        // The list opens at the section being read, except when that would hide the way back.
        if (current > 0 && !hasBackRow) {
            list.setSelectionFromTop(list.getHeaderViewsCount() + current, dp(CURRENT_BOOKMARK_OFFSET_DP));
        }
    }

    /** The card sits above the navigation bar or the keyboard and never reaches the status bar. */
    private void keepCardClearOfBars(@NonNull View screen, @NonNull View card) {
        final int cardBottom = card.getPaddingBottom();
        ViewCompat.setOnApplyWindowInsetsListener(screen, (view, windowInsets) -> {
            Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            int keyboard = windowInsets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
            boolean typing = keyboard > bars.bottom;
            // The keyboard leaves little room, so then the card may use all of it.
            int free = typing ? 0
                    : Math.round(getResources().getDisplayMetrics().heightPixels * GO_TO_FREE_SCREEN);
            view.setPadding(bars.left, bars.top + free, bars.right, typing ? keyboard : 0);
            card.setPadding(card.getPaddingLeft(), card.getPaddingTop(), card.getPaddingRight(),
                    cardBottom + (typing ? 0 : bars.bottom));
            return WindowInsetsCompat.CONSUMED;
        });
    }

    private void dismissGoTo() {
        if (goToDialog != null) goToDialog.dismiss();
    }

    private void onGoToDismissed(@NonNull Dialog closed) {
        if (goToDialog != closed) return;
        goToDialog = null;
        goToList = null;
        if (isFinishing() || isDestroyed()) return;
        pageView.requestFocus();
        moveScreenReaderTo(pageView);
    }

    /** Does nothing when no screen reader is on. */
    private static void moveScreenReaderTo(@NonNull View view) {
        view.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null);
    }

    /** The number with the digits getString() uses for the app's language. */
    private String localNumber(int value) {
        return String.format(getResources().getConfiguration().getLocales().get(0), "%d", value);
    }

    /** A jump the person asked for in the card; the page it leaves is the one to go back to. */
    private void leapTo(int page) {
        dismissGoTo();
        if (page != currentPage) backPage = currentPage;
        goToPage(page);
    }

    /**
     * Puts the page at the top of the screen, as a link does. The page asked for is the page being
     * read from that moment: a short last page never becomes the first visible one. The next touch
     * hands the number back to the viewport, and so does a short wait.
     */
    private void goToPage(int page) {
        PdfView view = pdfView;
        if (view == null || page < 1 || page > pageCount) return;
        if (pagesView != null) {
            pagesView.turnTo(page - 1);
            return;
        }
        main.removeCallbacks(endJump);
        pendingPageTarget = page;
        pendingRestoreIssued = true;
        jumpAlignmentsLeft = JUMP_ALIGNMENTS;
        currentPage = page;
        updatePageLabel();
        rememberPlace();
        alignJump(view, page);
        main.postDelayed(endJump, JUMP_SETTLE_MS);
    }

    /**
     * The viewer first has to measure the pages up to one that is far away. It then scrolls there
     * by itself, but to the middle of the screen, so the page is put at the top once more.
     */
    private void realignJump(@NonNull PdfView view) {
        if (jumpAlignmentsLeft <= 0) return;
        jumpAlignmentsLeft--;
        final int target = pendingPageTarget;
        view.post(() -> {
            if (view == pdfView && pendingRestoreIssued && pendingPageTarget == target) {
                alignJump(view, target);
            }
        });
    }

    private void alignJump(@NonNull PdfView view, int page) {
        try {
            PdfReaderLinks.scrollToTop(view, new PdfPoint(page - 1, new PointF(0f, 0f)));
        } catch (IllegalStateException notReady) {
            // The viewer is between documents. Tracking goes back to what it shows.
            followViewport();
        }
    }

    /* -------------------------------------------------------- page by page -- */

    /** "Scroll" or "Page by page", as the card offers it. One page has nothing to turn. */
    private void bindViewSwitch(@NonNull RadioGroup choices) {
        if (pageCount < 2) {
            choices.setVisibility(View.GONE);
            return;
        }
        choices.check(readsPageByPage() ? R.id.pdf_reader_view_pages : R.id.pdf_reader_view_scroll);
        choices.setOnCheckedChangeListener((group, chosen) -> {
            PdfReaderViewMode.remember(PdfReaderViewMode.store(this), chosen == R.id.pdf_reader_view_pages);
            dismissGoTo();
            applyReadingView();
        });
    }

    private boolean readsPageByPage() {
        return pageCount > 1 && PdfReaderViewMode.isPageByPage(PdfReaderViewMode.store(this));
    }

    /**
     * Lays "Page by page" over the viewer, or takes it away, on the same page. The viewer keeps the
     * document either way.
     */
    private void applyReadingView() {
        if (pdfView == null || isFinishing() || isDestroyed() || readsPageByPage() == (pagesView != null)) return;
        PdfDocument document = pdfView.getPdfDocument();
        if (document == null) {
            // The viewer is between documents; what it shows stays in view.
            setViewerHidden(false);
            return;
        }
        if (pagesView != null) {
            closePages();
            goToPage(currentPage);
            return;
        }
        pagesView = new PdfReaderPagesView(this, document, pageCount, currentPage - 1, new PdfReaderPagesView.Host() {
            @Override
            public void onPageTurned(int page) {
                currentPage = page + 1;
                updatePageLabel();
                rememberPlace();
            }

            @Override
            public void onPageShown(int page) {
                setViewerHidden(true);
                // The page's links are read now, so a tap finds them ready.
                PdfReaderLinks.find(document, new PdfPoint(page, new PointF(-1f, -1f)), linkIndex(), hit -> { });
            }

            @Override
            public void onTap(@Nullable PdfPoint point, boolean turns) {
                onPagesTapped(document, point, turns);
            }
        });
        pdfView.clearCurrentSelection();
        ((ViewGroup) contentContainer).addView(pagesView);
        // The keys turn pages from the first press on.
        if (!searchActive) pagesView.requestFocus();
        applySearchHighlights();
    }

    private void closePages() {
        PdfReaderPagesView pages = pagesView;
        pagesView = null;
        if (pages == null) return;
        ((ViewGroup) contentContainer).removeView(pages);
        setViewerHidden(false);
    }

    /** Out of sight, it takes no touch and a screen reader passes it by. */
    private void setViewerHidden(boolean hidden) {
        PdfViewerFragment viewer = viewer();
        View view = viewer == null ? null : viewer.getView();
        if (view != null) view.setVisibility(hidden ? View.INVISIBLE : View.VISIBLE);
    }

    /** As {@link #onPageTapped}: a link is followed; else the page turns, or the bars come and go. */
    private void onPagesTapped(@NonNull PdfDocument document, @Nullable PdfPoint point, boolean turns) {
        final PdfReaderPagesView pages = pagesView;
        if (pages == null) return;
        if (point == null) {
            if (turns) pages.settleTap(true);
            else if (!searchActive) setFullScreen(!fullScreen);
            return;
        }
        final int generation = ++tapGeneration;
        PdfReaderLinks.find(document, point, linkIndex(), hit -> main.post(() -> {
            if (generation != tapGeneration || pages != pagesView || isFinishing() || isDestroyed()) return;
            // At the side of the page it may have turned already.
            if (turns && !pages.settleTap(hit == null)) return;
            if (hit == null) {
                if (!turns && !searchActive) setFullScreen(!fullScreen);
            } else if (hit.internal) {
                goToPage(hit.page + 1);
            } else {
                pages.openWebLink(point, this::openWebLink);
            }
        }));
    }

    /** The way the viewer opens it. */
    @SuppressLint("RestrictedApi")
    private void openWebLink(@NonNull Uri link) {
        if (pdfView != null) pdfView.openExternalLink$pdf_viewer(link);
    }

    /** The bookmark rows. The list keeps only the rows on screen, so 2,000 cost no more than ten. */
    private final class BookmarkAdapter extends BaseAdapter {
        private final List<PdfReaderBookmarks.Bookmark> bookmarks;
        private final int current;

        BookmarkAdapter(@NonNull List<PdfReaderBookmarks.Bookmark> bookmarks, int current) {
            this.bookmarks = bookmarks;
            this.current = current;
        }

        @Override public int getCount() { return bookmarks.size(); }
        @Override public Object getItem(int position) { return bookmarks.get(position); }
        @Override public long getItemId(int position) { return position; }

        @Override
        public View getView(int position, View recycled, ViewGroup parent) {
            PdfReaderBookmarkRow row = recycled instanceof PdfReaderBookmarkRow
                    ? (PdfReaderBookmarkRow) recycled
                    : (PdfReaderBookmarkRow) LayoutInflater.from(PdfReaderActivity.this)
                            .inflate(R.layout.pdf_reader_bookmark_row, parent, false);
            PdfReaderBookmarks.Bookmark bookmark = bookmarks.get(position);
            row.bind(bookmark, localNumber(bookmark.page),
                    getString(R.string.pdf_reader_bookmark, bookmark.title, bookmark.page),
                    position == current);
            return row;
        }
    }

    /* -------------------------------------------------------------- states -- */

    private void showLoading() {
        loadingView.setVisibility(View.VISIBLE);
        errorView.setVisibility(View.GONE);
        contentContainer.setVisibility(View.INVISIBLE);
        setCoveredContentHidden(true);
        setActionsEnabled(false);
    }

    private void showViewer() {
        loadingView.setVisibility(View.GONE);
        errorView.setVisibility(View.GONE);
        contentContainer.setVisibility(View.VISIBLE);
        setCoveredContentHidden(false);
        setActionsEnabled(true);
    }

    private void showError() {
        failed = true;
        loadingView.setVisibility(View.GONE);
        contentContainer.setVisibility(View.GONE);
        errorView.setVisibility(View.VISIBLE);
        setCoveredContentHidden(true);
        setActionsEnabled(false);
        dismissTools();
        dismissGoTo();

        // The error is where the person now is, so that is where focus goes, and
        // it is announced without a cause anyone would have to decode.
        errorView.setFocusable(true);
        errorView.setFocusableInTouchMode(true);
        errorView.requestFocus();
        errorView.announceForAccessibility(
                getString(R.string.pdf_reader_error_title) + ". " + getString(R.string.pdf_reader_error_body));
    }

    /** An overlay covers the reader, so a screen reader must not walk what is behind it. */
    private void setCoveredContentHidden(boolean hidden) {
        int mode = hidden
                ? View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                : View.IMPORTANT_FOR_ACCESSIBILITY_AUTO;
        topBar.setImportantForAccessibility(mode);
        contentContainer.setImportantForAccessibility(mode);
    }

    private void setActionsEnabled(boolean enabled) {
        boolean idle = enabled && !sharePending && !savePending && !signaturePending;
        searchButton.setEnabled(enabled);
        toolsButton.setEnabled(enabled);
        shareButton.setEnabled(idle);
        saveButton.setEnabled(idle);
        float alpha = enabled ? 1f : 0.4f;
        searchButton.setAlpha(alpha);
        toolsButton.setAlpha(alpha);
        shareButton.setAlpha(idle ? 1f : 0.4f);
        saveButton.setAlpha(idle ? 1f : 0.4f);
    }

    private void hideMessageBanner() {
        if (messageView != null) messageView.setVisibility(View.GONE);
    }

    private void showMessage(int textId) {
        messageView.setText(textId);
        messageView.setVisibility(View.VISIBLE);
        messageView.announceForAccessibility(getString(textId));
        main.removeCallbacks(hideMessage);
        main.postDelayed(hideMessage, MESSAGE_VISIBLE_MS);
    }

    /* ------------------------------------------------------------- actions -- */

    @Nullable
    private PdfViewerFragment viewer() {
        Fragment fragment = getSupportFragmentManager().findFragmentByTag(FRAGMENT_TAG);
        return fragment instanceof PdfViewerFragment ? (PdfViewerFragment) fragment : null;
    }

    /** The reader draws its own chrome, so the built-in floating toolbox stays hidden. */
    private void hideToolbox() {
        PdfViewerFragment viewer = viewer();
        if (viewer != null && viewer.getView() != null) viewer.setToolboxVisible(false);
    }

    private boolean isSearchActive() {
        return searchActive;
    }

    /**
     * Search deliberately does not use PdfViewerFragment's highlight pipeline. That pipeline
     * materializes all highlight rectangles on the main thread and has produced user-perceived
     * ANRs for match-heavy documents. Our search runs on the existing background executor,
     * remains cancellable, keeps at most {@link PdfReaderSearchEngine#MAX_MATCHES} matches with
     * their rectangles, and hands them to the PdfView once as highlights: every match on the
     * page is marked and the current one is drawn in a stronger colour.
     *
     * The search field takes the top bar's place, so the page and its highlights stay in view
     * while the person moves between matches.
     */
    private void setSearchActive(boolean active) {
        if (!active) {
            dismissSearch();
            return;
        }
        searchActive = true;
        if (session == null || pdfView == null || executor == null) return;
        showSearch();
    }

    private void showSearch() {
        if (fullScreen) setFullScreen(false);
        topBar.setVisibility(View.GONE);
        searchBar.setVisibility(View.VISIBLE);
        searchInput.requestFocus();
        android.view.inputmethod.InputMethodManager keyboard =
                (android.view.inputmethod.InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (keyboard != null) keyboard.showSoftInput(searchInput, 0);
        updateSearchCount();
    }

    private void bindSearchBar() {
        searchBar = findViewById(R.id.pdf_reader_search_bar);
        searchInput = findViewById(R.id.pdf_reader_search_input);
        searchCount = findViewById(R.id.pdf_reader_search_count);
        searchPreviousButton = findViewById(R.id.pdf_reader_search_previous);
        searchNextButton = findViewById(R.id.pdf_reader_search_next);
        findViewById(R.id.pdf_reader_search_close).setOnClickListener(view -> setSearchActive(false));
        searchPreviousButton.setOnClickListener(view -> moveToSearchResult(-1));
        searchNextButton.setOnClickListener(view -> moveToSearchResult(1));
        searchInput.setOnEditorActionListener((view, actionId, event) -> {
            // The keyboard's Search key arrives as the IME action, and some keyboards also pass the
            // Enter key itself on (down and up). One press acts once.
            if (actionId != android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH) {
                if (event == null || event.getKeyCode() != android.view.KeyEvent.KEYCODE_ENTER) return false;
                if (event.getAction() != android.view.KeyEvent.ACTION_UP) return true;
            }
            long now = android.os.SystemClock.uptimeMillis();
            if (now - lastSearchKeyAt < SEARCH_KEY_REPEAT_MS) return true;
            lastSearchKeyAt = now;
            main.removeCallbacks(searchAsTyped);
            String query = searchInput.getText().toString();
            // Search again only for a new query; Enter on the same one moves to the next match.
            if (query.equals(searchedQuery) && searchMatches.size() > 0) moveToSearchResult(1);
            else runSearch();
            return true;
        });
        searchInput.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) { }
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) { }
            @Override public void afterTextChanged(android.text.Editable s) {
                main.removeCallbacks(searchAsTyped);
                if (!searchActive) return;
                if (s.toString().strip().isEmpty()) {
                    cancelSearchTask();
                    searchGeneration++;
                    clearSearchResults();
                    return;
                }
                main.postDelayed(searchAsTyped, SEARCH_TYPING_DELAY_MS);
            }
        });
        setSearchNavigationEnabled(false);
    }

    private void runSearch() {
        if (searchInput == null || session == null || executor == null) {
            showMessage(R.string.pdf_reader_search_unavailable);
            return;
        }
        String query = searchInput.getText().toString();
        if (query.strip().isEmpty()) {
            clearSearchResults();
            return;
        }
        if (query.length() > PdfReaderSearchEngine.MAX_QUERY_CHARACTERS) {
            showMessage(R.string.pdf_reader_search_invalid);
            return;
        }
        if (query.equals(searchedQuery) && searchTask == null) return;

        cancelSearchTask();
        int generation = ++searchGeneration;
        searchMatches = java.util.Collections.emptyList();
        searchResultIndex = 0;
        searchTruncated = false;
        searchedQuery = null;
        applySearchHighlights();
        setSearchNavigationEnabled(false);
        searchCount.setText(R.string.pdf_reader_searching);

        final PdfReaderDocumentSession activeSession = session;
        final char[] password = documentPassword == null ? null : documentPassword.clone();
        try {
            searchTask = executor.submit(() -> {
                PdfReaderSearchEngine.Result result;
                try {
                    result = new PdfReaderSearchEngine(getApplicationContext()).search(
                            activeSession.snapshotForVerification(), password, query);
                } catch (RuntimeException failure) {
                    clearPassword(password);
                    result = new PdfReaderSearchEngine.Result(
                            PdfReaderSearchEngine.Status.UNAVAILABLE, new int[0], false);
                }
                final PdfReaderSearchEngine.Result completed = result;
                main.post(() -> showSearchResults(generation, query, completed));
            });
        } catch (RejectedExecutionException rejected) {
            clearPassword(password);
            searchCount.setText("");
            showMessage(R.string.pdf_reader_search_unavailable);
        }
    }

    private void showSearchResults(int generation, @NonNull String query,
            @NonNull PdfReaderSearchEngine.Result result) {
        if (generation != searchGeneration || !searchActive || isFinishing() || isDestroyed()) return;
        searchTask = null;
        if (result.status == PdfReaderSearchEngine.Status.CANCELLED) return;
        if (result.status == PdfReaderSearchEngine.Status.INVALID_QUERY) {
            searchCount.setText("");
            showMessage(R.string.pdf_reader_search_invalid);
            return;
        }
        if (result.status != PdfReaderSearchEngine.Status.COMPLETE) {
            searchCount.setText("");
            showMessage(R.string.pdf_reader_search_unavailable);
            return;
        }
        searchedQuery = query;
        searchMatches = result.matches;
        searchTruncated = result.truncated;
        if (searchMatches.isEmpty()) {
            applySearchHighlights();
            updateSearchCount();
            showMessage(R.string.pdf_reader_search_none);
            return;
        }

        // Start from the first match on or after the page the person is reading.
        searchResultIndex = 0;
        for (int index = 0; index < searchMatches.size(); index++) {
            if (searchMatches.get(index).page + 1 >= currentPage) {
                searchResultIndex = index;
                break;
            }
        }
        setSearchNavigationEnabled(true);
        showCurrentSearchResult();
    }

    private void moveToSearchResult(int delta) {
        if (searchMatches.isEmpty()) return;
        int count = searchMatches.size();
        searchResultIndex = ((searchResultIndex + delta) % count + count) % count;
        showCurrentSearchResult();
    }

    private void showCurrentSearchResult() {
        if (pdfView == null || searchMatches.isEmpty()) return;
        PdfReaderSearchEngine.Match match = searchMatches.get(searchResultIndex);
        applySearchHighlights();
        updateSearchCount();
        if (pagesView != null) {
            pagesView.reveal(new PdfPoint(match.page, match.rectCount() == 0 ? new PointF(0f, 0f)
                    : new PointF((match.rects[0] + match.rects[2]) / 2f, (match.rects[1] + match.rects[3]) / 2f)));
            return;
        }
        try {
            if (match.rectCount() > 0) {
                // Centre the match itself, so it is in view even when the page is zoomed in.
                float x = (match.rects[0] + match.rects[2]) / 2f;
                float y = (match.rects[1] + match.rects[3]) / 2f;
                pdfView.scrollToPosition(new PdfPoint(match.page, new android.graphics.PointF(x, y)));
            } else {
                pdfView.scrollToPage(match.page);
            }
        } catch (IllegalStateException unavailable) {
            showMessage(R.string.pdf_reader_search_unavailable);
            setSearchNavigationEnabled(false);
        }
    }

    /** Every match in the highlight colour, the current one in a stronger one; none when closed. */
    private void applySearchHighlights() {
        if (pdfView == null) return;
        ArrayList<Highlight> highlights = new ArrayList<>();
        if (searchActive) {
            for (int index = 0; index < searchMatches.size(); index++) {
                PdfReaderSearchEngine.Match match = searchMatches.get(index);
                int color = index == searchResultIndex ? CURRENT_MATCH_COLOR : MATCH_COLOR;
                for (int rect = 0; rect < match.rectCount(); rect++) {
                    highlights.add(new Highlight(new PdfRect(match.page,
                            match.rects[rect * 4], match.rects[rect * 4 + 1],
                            match.rects[rect * 4 + 2], match.rects[rect * 4 + 3]), color));
                }
            }
        }
        if (pagesView != null) pagesView.setMarks(highlights);
        try {
            pdfView.setHighlights(highlights);
        } catch (RuntimeException ignored) {
            // A viewer between documents has nowhere to draw them; the next result tries again.
        }
    }

    private void updateSearchCount() {
        if (searchCount == null) return;
        if (searchedQuery == null) {
            if (searchTask == null) searchCount.setText("");
            return;
        }
        int total = searchMatches.size();
        int position = total == 0 ? 0 : searchResultIndex + 1;
        searchCount.setText(getString(searchTruncated
                ? R.string.pdf_reader_search_count_limited
                : R.string.pdf_reader_search_count, position, total));
        if (total > 0) {
            int page = searchMatches.get(searchResultIndex).page + 1;
            searchCount.setContentDescription(getString(searchTruncated
                    ? R.string.pdf_reader_search_match_limited
                    : R.string.pdf_reader_search_match, position, total, page));
        } else {
            searchCount.setContentDescription(getString(R.string.pdf_reader_search_none));
        }
    }

    private void clearSearchResults() {
        searchMatches = java.util.Collections.emptyList();
        searchResultIndex = 0;
        searchTruncated = false;
        searchedQuery = null;
        setSearchNavigationEnabled(false);
        if (searchCount != null) {
            searchCount.setText("");
            searchCount.setContentDescription(null);
        }
        applySearchHighlights();
    }

    private void setSearchNavigationEnabled(boolean enabled) {
        for (ImageButton button : new ImageButton[] {searchPreviousButton, searchNextButton}) {
            if (button == null) continue;
            button.setEnabled(enabled);
            button.setAlpha(enabled ? 1f : 0.4f);
        }
    }

    private void dismissSearch() {
        main.removeCallbacks(searchAsTyped);
        cancelSearchTask();
        searchGeneration++;
        searchActive = false;
        clearSearchResults();
        if (searchInput != null) {
            android.view.inputmethod.InputMethodManager keyboard =
                    (android.view.inputmethod.InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (keyboard != null) keyboard.hideSoftInputFromWindow(searchInput.getWindowToken(), 0);
            searchInput.getText().clear();
            searchInput.clearFocus();
        }
        if (searchBar != null) searchBar.setVisibility(View.GONE);
        if (topBar != null && !fullScreen) topBar.setVisibility(View.VISIBLE);
    }

    private void cancelSearchTask() {
        Future<?> task = searchTask;
        searchTask = null;
        if (task != null) task.cancel(true);
    }

    /* ---------------------------------------------------------- full screen -- */

    /**
     * Full-screen reading (Play review, Nov 2026: "provide full screen view option"): the bar
     * and the system bars go away and the page takes the whole screen. A tap on the page, Back,
     * or a swipe from the edge (which shows the system bars for a moment) brings them back.
     */
    private void setFullScreen(boolean enabled) {
        if (enabled && (searchActive || pageCount <= 0)) return;
        fullScreen = enabled;
        topBar.setVisibility(enabled ? View.GONE : View.VISIBLE);
        barRule.setVisibility(enabled ? View.GONE : View.VISIBLE);
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (enabled) {
            controller.setSystemBarsBehavior(
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            controller.hide(WindowInsetsCompat.Type.systemBars());
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars());
        }
    }

    /**
     * A single tap on the page, as the stock viewer would report it. A tap on a link is the
     * link's; any other tap shows or hides the bars. Internal links are also scrolled so their
     * target starts at the top of the screen: the stock viewer centres it, which put a
     * section's heading half way down, and it ignored destinations without a position ("Fit").
     */
    private boolean onPageTapped(@NonNull MotionEvent tap) {
        PdfView view = pdfView;
        if (view == null || pagesView != null || pageCount <= 0 || searchActive) return false;
        int[] origin = new int[2];
        view.getLocationOnScreen(origin);
        float x = tap.getRawX() - origin[0];
        float y = tap.getRawY() - origin[1];
        if (x < 0 || y < 0 || x > view.getWidth() || y > view.getHeight()) return false;
        PdfPoint point = view.viewToPdfPoint(x, y);
        PdfDocument document = view.getPdfDocument();
        if (point == null || document == null) {
            setFullScreen(!fullScreen);
            return true;
        }
        final int generation = ++tapGeneration;
        PdfReaderLinks.find(document, point, linkIndex(), hit -> main.post(() -> {
            if (generation != tapGeneration || view != pdfView || isFinishing() || isDestroyed()) return;
            if (hit == null) {
                setFullScreen(!fullScreen);
            } else if (hit.internal) {
                scrollToLinkTarget(view, hit);
            }
            // An external link was opened by the viewer itself.
        }));
        return true;
    }

    @Nullable
    private PdfReaderLinkIndex linkIndex() {
        if (linkIndex == null && session != null) {
            try {
                linkIndex = new PdfReaderLinkIndex(this, session.snapshotForVerification(), documentPassword);
            } catch (IllegalStateException closed) {
                return null;
            }
        }
        return linkIndex;
    }

    private void closeLinkIndex() {
        PdfReaderLinkIndex index = linkIndex;
        linkIndex = null;
        if (index != null) {
            // It may be reading a page for a tap; close it on the thread that reads.
            PdfReaderLinks.closeLater(index);
        }
    }

    private void scrollToLinkTarget(@NonNull PdfView view, @NonNull PdfReaderLinks.Hit hit) {
        if (hit.page < 0 || (pageCount > 0 && hit.page >= pageCount)) return;
        try {
            if (Float.isNaN(hit.y)) {
                view.scrollToPage(hit.page);
            } else {
                PdfReaderLinks.scrollToTop(view, new PdfPoint(hit.page,
                        new android.graphics.PointF(Float.isNaN(hit.x) ? 0f : hit.x, hit.y)));
            }
        } catch (IllegalStateException notReady) {
            // The viewer already moved towards the link; leave it there.
        }
    }

    private void share() {
        if (sharePending || session == null || ref == null) return;
        sharePending = true;
        setActionsEnabled(errorView.getVisibility() != View.VISIBLE);
        actions.share(ref, displayName, result -> {
            sharePending = false;
            setActionsEnabled(errorView.getVisibility() != View.VISIBLE);
            // A share that did not happen leaves the document exactly where it was.
            if (result == null || !result.completed()) showMessage(R.string.pdf_reader_share_failed);
        });
    }

    /**
     * Keep a copy of the PDF the reader is looking at.
     *
     * Someone who arrived here from a browser or a mail attachment has the
     * document on screen but nothing of their own yet; sharing passes it on,
     * which is not the same as keeping it.
     */
    private void save() {
        if (savePending || sharePending || session == null || ref == null) return;
        savePending = true;
        setActionsEnabled(errorView.getVisibility() != View.VISIBLE);
        actions.save(ref, displayName, result -> {
            int message = result != null && result.completed()
                    ? R.string.pdf_reader_saved
                    : R.string.pdf_reader_save_failed;
            if (isFinishing() || isDestroyed()) {
                // The save went on after Back, so its result has no reader left to show it.
                Toast.makeText(getApplicationContext(), getText(message), Toast.LENGTH_LONG).show();
                return;
            }
            savePending = false;
            setActionsEnabled(errorView.getVisibility() != View.VISIBLE);
            // A save that did not happen leaves the document exactly where it was.
            showMessage(message);
        });
    }

    /* --------------------------------------------------------------- tools -- */

    private void showTools() {
        if (toolsDialog != null && toolsDialog.isShowing()) return;

        View sheet = LayoutInflater.from(this).inflate(R.layout.pdf_reader_tools_sheet, null, false);
        LinearLayout list = sheet.findViewById(R.id.pdf_reader_tool_list);
        LayoutInflater inflater = LayoutInflater.from(this);
        TextView fullScreenRow = (TextView) inflater.inflate(R.layout.pdf_reader_tool_row, list, false);
        fullScreenRow.setText(R.string.pdf_reader_full_screen);
        fullScreenRow.setOnClickListener(view -> {
            dismissTools();
            setFullScreen(true);
        });
        list.addView(fullScreenRow);
        TextView verifyRow = (TextView) inflater.inflate(R.layout.pdf_reader_tool_row, list, false);
        verifyRow.setText(R.string.pdf_reader_verify_signatures);
        verifyRow.setContentDescription(getString(R.string.pdf_reader_verify_signatures_description));
        verifyRow.setOnClickListener(view -> verifyDigitalSignatures());
        list.addView(verifyRow);
        for (ReaderTool tool : TOOLS) {
            if (!PdfReaderLaunchContract.toolPaths().contains(tool.path)) continue;
            TextView row = (TextView) inflater.inflate(R.layout.pdf_reader_tool_row, list, false);
            String name = getString(tool.name);
            row.setText(name);
            row.setContentDescription(getString(R.string.pdf_reader_tool_row, name));
            final String path = tool.path;
            row.setOnClickListener(view -> finishWithTool(path));
            list.addView(row);
        }

        View scroller = sheet.findViewById(R.id.pdf_reader_tool_scroll);
        scroller.getLayoutParams().height =
                Math.round(getResources().getDisplayMetrics().heightPixels * 0.55f);

        sheet.findViewById(R.id.pdf_reader_tools_close).setOnClickListener(view -> dismissTools());
        sheet.setPadding(
                sheet.getPaddingLeft(),
                sheet.getPaddingTop(),
                sheet.getPaddingRight(),
                sheet.getPaddingBottom() + bottomInset);

        Dialog dialog = new Dialog(this, R.style.PdfReaderToolsDialog);
        dialog.setContentView(sheet);
        dialog.setCanceledOnTouchOutside(true);
        Window window = dialog.getWindow();
        if (window != null) window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        toolsDialog = dialog;
        dialog.show();

        // Applied after show, where the window actually exists, so the anchored
        // size is the one that survives to the screen.
        if (window != null) {
            window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT);
            window.setGravity(Gravity.BOTTOM);
        }
    }

    private void dismissTools() {
        if (toolsDialog != null) {
            toolsDialog.dismiss();
            toolsDialog = null;
        }
    }

    private void verifyDigitalSignatures() {
        if (isFinishing() || isDestroyed()) return;
        if (signaturePending || session == null || executor == null) return;
        dismissTools();
        signaturePending = true;
        setActionsEnabled(errorView.getVisibility() != View.VISIBLE);
        signatureDialog = new AlertDialog.Builder(this)
                .setTitle(R.string.pdf_reader_signature_checking_title)
                .setMessage(R.string.pdf_reader_signature_checking_body)
                .setCancelable(false)
                .create();
        signatureDialog.show();
        final PdfReaderDocumentSession activeSession = session;
        final char[] verificationPassword = documentPassword == null
                ? null : documentPassword.clone();
        try {
            executor.execute(() -> {
                PdfSignatureReport report = verifySignatures(activeSession, verificationPassword);
                main.post(() -> showSignatureReport(report));
            });
        } catch (RejectedExecutionException rejected) {
            clearPassword(verificationPassword);
            showSignatureReport(PdfSignatureReport.malformed());
        }
    }

    private PdfSignatureReport verifySignatures(PdfReaderDocumentSession activeSession,
            @Nullable char[] password) {
        try {
            return new PdfSignatureVerifier(getApplicationContext())
                    .verify(activeSession.snapshotForVerification(), password);
        } catch (RuntimeException | OutOfMemoryError unavailable) {
            return PdfSignatureReport.malformed();
        } finally {
            clearPassword(password);
        }
    }

    private void showSignatureReport(@NonNull PdfSignatureReport report) {
        if (isFinishing() || isDestroyed()) return;
        signatureVerificationPresented = true;
        signaturePending = false;
        setActionsEnabled(errorView.getVisibility() != View.VISIBLE);
        dismissSignatureDialog();
        String message;
        if (report.encrypted) {
            message = getString(R.string.pdf_reader_signature_encrypted);
        } else if (report.malformed) {
            message = getString(R.string.pdf_reader_signature_malformed);
        } else if (report.signatures.isEmpty()) {
            message = getString(R.string.pdf_reader_signature_none);
        } else {
            StringBuilder text = new StringBuilder();
            for (int index = 0; index < report.signatures.size(); index++) {
                if (index > 0) text.append("\n\n");
                PdfSignatureReport.Signature signature = report.signatures.get(index);
                text.append(getString(R.string.pdf_reader_signature_number, index + 1)).append('\n')
                        .append(getString(R.string.pdf_reader_signature_signer, signature.signerName)).append('\n')
                        .append(getString(R.string.pdf_reader_signature_integrity,
                                integrityText(signature))).append('\n')
                        .append(getString(R.string.pdf_reader_signature_trust,
                                trustText(signature.trust))).append('\n')
                        .append(getString(R.string.pdf_reader_signature_validity,
                                validityText(signature))).append('\n')
                        .append(getString(R.string.pdf_reader_signature_revocation,
                                revocationText(signature.revocation))).append('\n')
                        .append(getString(R.string.pdf_reader_signature_timestamp,
                                timestampText(signature.timestampLtv)));
                if (signature.legacyWeakAlgorithm) {
                    text.append('\n').append(getString(R.string.pdf_reader_signature_sha1_warning));
                }
            }
            text.append("\n\n").append(getString(R.string.pdf_reader_signature_offline_note));
            message = text.toString();
        }
        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle(R.string.pdf_reader_signature_results_title)
                .setMessage(message)
                .setPositiveButton(android.R.string.ok, null);
        if (PdfSignatureReport.fullyVerified(report)) {
            builder.setNeutralButton(R.string.pdf_reader_verified_copy_action,
                    (dialog, which) -> createVerifiedCopy(report));
        }
        signatureDialog = builder.create();
        signatureDialog.show();
    }

    private void createVerifiedCopy(PdfSignatureReport report) {
        dismissSignatureDialog();
        signatureDialog = new AlertDialog.Builder(this)
                .setTitle(R.string.pdf_reader_verified_copy_action)
                .setItems(new CharSequence[] { getString(R.string.pdf_reader_verified_copy_print),
                        getString(R.string.pdf_reader_verified_copy_share) },
                        (dialog, which) -> createVerifiedCopy(report, which == 0))
                .setNegativeButton(android.R.string.cancel, null).create();
        signatureDialog.show();
    }

    private void createVerifiedCopy(PdfSignatureReport report, boolean printing) {
        if (!PdfSignatureReport.fullyVerified(report) || signaturePending || session == null
                || executor == null || isFinishing() || isDestroyed()) return;
        signaturePending = true;
        setActionsEnabled(errorView.getVisibility() != View.VISIBLE);
        dismissSignatureDialog();
        signatureDialog = new AlertDialog.Builder(this)
                .setMessage(R.string.pdf_reader_verified_copy_progress)
                .setCancelable(false).create();
        signatureDialog.show();
        final PdfReaderDocumentSession activeSession = session;
        final String name = displayName;
        final Path outputDir = getCacheDir().toPath().resolve(PdfVerifiedCopy.CACHE_DIRECTORY);
        final char[] password = documentPassword == null ? null : documentPassword.clone();
        final Date checkedAt = Date.from(report.signatures.get(0).evaluatedAt);
        verifiedCopyPassword = password;
        try {
            executor.execute(() -> {
                PdfVerifiedCopy.Result result = null;
                try {
                    Path snapshot = activeSession.snapshotForVerification();
                    result = printing
                            ? PdfVerifiedCopy.prepareForPrint(getApplicationContext(), snapshot, password)
                            : PdfVerifiedCopy.create(getApplicationContext(), snapshot, password, name,
                                    checkedAt, outputDir);
                } catch (Exception | OutOfMemoryError failure) {
                    // Keep file contents, paths and credentials out of logs and UI messages.
                    // A PDF too large for this device's memory fails the copy, not the app.
                } finally {
                    clearPassword(password);
                }
                final PdfVerifiedCopy.Result completed = result;
                main.post(() -> showVerifiedCopy(completed, printing, checkedAt));
            });
        } catch (RejectedExecutionException unavailable) {
            clearPassword(password);
            showVerifiedCopy(null, printing, checkedAt);
        }
    }

    private void showVerifiedCopy(@Nullable PdfVerifiedCopy.Result copy, boolean printing, Date checkedAt) {
        verifiedCopyPassword = null;
        if (isFinishing() || isDestroyed()) return;
        signaturePending = false;
        setActionsEnabled(errorView.getVisibility() != View.VISIBLE);
        dismissSignatureDialog();
        if (copy == null) {
            showMessage(R.string.pdf_reader_verified_copy_failed);
        } else if (copy.outcome == PdfVerifiedCopy.Outcome.NO_SIGNATURE_BOX) {
            showMessage(R.string.pdf_reader_verified_copy_no_box);
        } else if (copy.outcome == PdfVerifiedCopy.Outcome.UNSUPPORTED_SIGNATURE_BOX) {
            showMessage(R.string.pdf_reader_verified_copy_unsupported_box);
        } else if (copy.outcome == PdfVerifiedCopy.Outcome.PASSWORD_UNSUPPORTED) {
            showMessage(R.string.pdf_reader_verified_copy_password_unsupported);
        } else if (printing) {
            printVerifiedCopy(copy, checkedAt);
        } else {
            shareVerifiedCopy(copy);
        }
    }

    private void shareVerifiedCopy(PdfVerifiedCopy.Result copy) {
        try {
            Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", copy.path.toFile());
            Intent send = new Intent(Intent.ACTION_SEND).setType("application/pdf")
                    .putExtra(Intent.EXTRA_STREAM, uri)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            send.setClipData(ClipData.newRawUri("PDF", uri));
            startActivity(Intent.createChooser(send, getString(R.string.pdf_reader_verified_copy_share)));
        } catch (RuntimeException unavailable) {
            showMessage(R.string.pdf_reader_verified_copy_failed);
        }
    }

    private void printVerifiedCopy(PdfVerifiedCopy.Result copy, Date checkedAt) {
        PdfVerifiedCopyPrintAdapter adapter = new PdfVerifiedCopyPrintAdapter(this, copy, documentPassword, checkedAt,
                PdfVerifiedCopy.copyName(displayName));
        try {
            PrintManager manager = (PrintManager) getSystemService(PRINT_SERVICE);
            if (manager == null) throw new IllegalStateException("Printing unavailable");
            manager.print(PdfVerifiedCopy.copyName(displayName), adapter, null);
        } catch (RuntimeException unavailable) {
            adapter.onFinish();
            showMessage(R.string.pdf_reader_verified_copy_failed);
        }
    }

    private String integrityText(PdfSignatureReport.Signature signature) {
        switch (signature.integrity) {
            case VALID:
                return getString(signature.coverage == PdfSignatureReport.Coverage.WHOLE_DOCUMENT
                        ? R.string.pdf_reader_signature_integrity_whole
                        : R.string.pdf_reader_signature_integrity_revision);
            case INVALID: return getString(R.string.pdf_reader_signature_integrity_invalid);
            case UNSUPPORTED: return getString(R.string.pdf_reader_signature_unsupported);
            default: return getString(R.string.pdf_reader_signature_indeterminate);
        }
    }

    private String trustText(PdfSignatureReport.Trust value) {
        switch (value) {
            case TRUSTED: return getString(R.string.pdf_reader_signature_trusted);
            case TRUSTED_CCA_INDIA_2022: return getString(R.string.pdf_reader_signature_trusted_cca);
            case UNTRUSTED: return getString(R.string.pdf_reader_signature_untrusted);
            default: return getString(R.string.pdf_reader_signature_indeterminate);
        }
    }

    private String validityText(PdfSignatureReport.Signature signature) {
        switch (signature.certificateValidity) {
            case VALID: return signature.trustedTimestamp == null
                    ? getString(R.string.pdf_reader_signature_certificate_valid)
                    : getString(R.string.pdf_reader_signature_certificate_valid_at_timestamp,
                    java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM,
                            java.text.DateFormat.SHORT).format(Date.from(signature.trustedTimestamp)));
            case EXPIRED: return signature.certificateNotAfter == null
                    ? getString(R.string.pdf_reader_signature_certificate_expired)
                    : getString(R.string.pdf_reader_signature_certificate_expired_on,
                    signature.certificateNotAfter.toString().substring(0, 10));
            case NOT_YET_VALID: return getString(R.string.pdf_reader_signature_certificate_future);
            default: return getString(R.string.pdf_reader_signature_indeterminate);
        }
    }

    private String revocationText(PdfSignatureReport.Revocation value) {
        switch (value) {
            case GOOD: return getString(R.string.pdf_reader_signature_revocation_good);
            case REVOKED: return getString(R.string.pdf_reader_signature_revocation_revoked);
            case OFFLINE_NOT_CHECKED: return getString(R.string.pdf_reader_signature_revocation_offline);
            default: return getString(R.string.pdf_reader_signature_indeterminate);
        }
    }

    private String timestampText(PdfSignatureReport.TimestampLtv value) {
        switch (value) {
            case VALID: return getString(R.string.pdf_reader_signature_timestamp_valid);
            case INVALID: return getString(R.string.pdf_reader_signature_timestamp_invalid);
            case ABSENT: return getString(R.string.pdf_reader_signature_timestamp_absent);
            case PRESENT_NOT_VERIFIED: return getString(R.string.pdf_reader_signature_timestamp_unverified);
            default: return getString(R.string.pdf_reader_signature_indeterminate);
        }
    }

    private void dismissSignatureDialog() {
        if (signatureDialog != null) {
            signatureDialog.dismiss();
            signatureDialog = null;
        }
    }

    /* -------------------------------------------------------------- result -- */

    private void finishClosed() {
        if (resultSent) return;
        resultSent = true;
        setResult(RESULT_OK, PdfReaderLaunchContract.closedResultIntent());
        finish();
    }

    private void finishWithTool(@NonNull String path) {
        if (resultSent) return;
        Intent result;
        try {
            result = PdfReaderLaunchContract.toolResultIntent(path);
        } catch (PdfReaderLaunchContract.Failure ignored) {
            finishClosed();
            return;
        }
        resultSent = true;
        dismissTools();
        setResult(RESULT_OK, result);
        finish();
    }

    /* ----------------------------------------------------------- lifecycle -- */

    @Override
    public void onConfigurationChanged(@NonNull Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // The tools sheet sizes itself from the current viewport. A handled
        // rotation keeps this Activity alive, so discard the old geometry and
        // let the next tap build a correctly sized sheet for the new viewport.
        dismissTools();
        dismissGoTo();
    }

    @Override
    protected void onResume() {
        super.onResume();
        hideToolbox();
    }

    private boolean canShowReaderUi() {
        return !isFinishing() && !isDestroyed()
                && getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)
                && !getSupportFragmentManager().isStateSaved();
    }

    /**
     * beta01 keeps its loading collector alive after STOPPED and shows its private password
     * DialogFragment before our hook. Remove an unfinished viewer before state saving to cancel
     * that collector and load job. Keep the immutable session, so return never copies it again.
     */
    private void suspendLoadingViewer() {
        if (pageCount > 0 && !isChangingConfigurations()) return;
        FragmentManager fragments = getSupportFragmentManager();
        Fragment fragment = fragments.findFragmentByTag(FRAGMENT_TAG);
        if (fragment == null || fragments.isDestroyed()) return;
        dismissPasswordDialog();
        passwordPromptPending = false;
        if (pendingDocumentPassword != null) {
            clearPassword(documentPassword);
            documentPassword = pendingDocumentPassword;
            pendingDocumentPassword = null;
        }
        retainedPasswordAttempted = false;
        viewerNeedsAttach = !isFinishing() && session != null && !failed;
        removeViewer();
    }

    @Override
    protected void onPause() {
        if (passwordDialog != null && passwordDialog.isShowing()) {
            passwordPromptPending = true;
            // Lifecycle dismissal is not user cancellation. Discard any unsubmitted password.
            dismissPasswordDialog();
        }
        super.onPause();
    }

    @Override
    protected void onStop() {
        suspendLoadingViewer();
        super.onStop();
    }

    @Override
    protected void onPostResume() {
        super.onPostResume();
        // ON_RESUME can be dispatched after onPostResume returns. Attach only after that event.
        main.post(this::resumeLoadingViewer);
    }

    private void resumeLoadingViewer() {
        if (!canShowReaderUi()) return;
        FragmentManager fragments = getSupportFragmentManager();
        if (viewerNeedsAttach && session != null && !failed) attachViewer(session);
        Fragment fragment = fragments.findFragmentByTag(FRAGMENT_TAG);
        if (passwordPromptPending && pageCount == 0 && fragment instanceof ReaderFragment) {
            requestDocumentPassword((ReaderFragment) fragment);
        }
    }

    @Override
    protected void onSaveInstanceState(@NonNull Bundle outState) {
        suspendLoadingViewer();
        super.onSaveInstanceState(outState);
        // The reader has no result launchers to restore. Pagination/form/view state can be huge
        // and is unused because this Activity explicitly reopens from its opaque ref.
        outState.clear();
        outState.putInt(STATE_PAGE, currentPage);
        outState.putBoolean(STATE_SEARCH, isSearchActive());
        outState.putBoolean(STATE_FAILED, failed);
        outState.putBoolean(STATE_SIGNATURE_PRESENTED, signatureVerificationPresented);
        outState.putBoolean(STATE_FULL_SCREEN, fullScreen);
    }

    @Override
    public Object onRetainCustomNonConfigurationInstance() {
        // The staged snapshot outlives this instance, so the next one attaches a
        // fresh fragment to the same session instead of copying the file again.
        if (session == null) return null;
        char[] password = documentPassword;
        documentPassword = null;
        return new RetainedSession(session, password, outline, backPage);
    }

    @Override
    protected void onDestroy() {
        main.removeCallbacks(hideMessage);
        main.removeCallbacks(searchAsTyped);
        main.removeCallbacks(endJump);
        dismissSearch();
        dismissTools();
        dismissGoTo();
        cancelOutlineRequest();
        dismissSignatureDialog();
        dismissPasswordDialog();
        closePages();
        // Framework fragment state is deliberately omitted, so explicitly clear its non-config
        // ViewModels on recreation instead of leaving an unused old document behind.
        if (isChangingConfigurations()) removeViewer();
        closeLinkIndex();
        if (actions != null) actions.close();
        if (executor != null) executor.shutdownNow();
        // A retained session belongs to the next instance. Only a real teardown
        // closes it, and close is idempotent by contract.
        if (!isChangingConfigurations()) closeSession();
        clearPasswords();
        clearPassword(verifiedCopyPassword);
        verifiedCopyPassword = null;
        session = null;
        pdfView = null;
        super.onDestroy();
    }

    /** The keys turn pages, but not while something is typed. */
    @Override
    public boolean onKeyDown(int key, @NonNull KeyEvent event) {
        if (pagesView != null && event.hasNoModifiers() && !(getCurrentFocus() instanceof EditText)
                && pagesView.turnByKey(key)) return true;
        return super.onKeyDown(key, event);
    }

    /**
     * Some touch drivers (seen on a Redmi 10A, Android 10) report a NaN coordinate. PdfView's
     * scroll handler in androidx.pdf 1.0.0-beta01 rounds the resulting NaN distance and throws.
     * Drop such events; the next ACTION_DOWN starts a clean gesture.
     */
    @Override
    public boolean dispatchTouchEvent(@NonNull MotionEvent event) {
        for (int i = 0; i < event.getPointerCount(); i++) {
            if (!Float.isFinite(event.getX(i)) || !Float.isFinite(event.getY(i))) return true;
        }
        // The person moves the pages now, so the page number follows them from here.
        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) followViewport();
        // Watch for a single tap on the page without taking the gesture from the viewer.
        if (tapDetector != null && contentContainer != null
                && contentContainer.getVisibility() == View.VISIBLE) {
            tapDetector.onTouchEvent(event);
        }
        return super.dispatchTouchEvent(event);
    }

    /* ------------------------------------------------------------ fragment -- */

    /** The stock viewer with its toolbox hidden and its page position reported back. */
    public static final class ReaderFragment extends PdfViewerFragment {
        /** pdf-viewer-fragment 1.0.0-beta01 shows its own password dialog under this tag. */
        private static final String STOCK_PASSWORD_DIALOG_TAG = "password-dialog";
        private PdfView readerView;

        @Nullable
        private PdfReaderActivity host() {
            return getActivity() instanceof PdfReaderActivity ? (PdfReaderActivity) getActivity() : null;
        }

        @Override
        public void onPasswordRequestedState$pdf_viewer_fragment() {
            PdfReaderActivity host = host();
            if (host == null) return;
            // Keep the SDK dialog attached but hidden. Removing it makes beta01 construct a
            // new dialog on a wrong-password retry, then dereference it before show() commits.
            // Only PDF Chef's prompt is visible and captures the password in memory.
            hideStockPasswordDialog();
            host.requestDocumentPassword(this);
        }

        private void hideStockPasswordDialog() {
            FragmentManager fragments = getChildFragmentManager();
            try {
                fragments.executePendingTransactions();
            } catch (IllegalStateException busy) {
                // Mid-transaction: try again once the manager is idle rather than
                // leaving a second password prompt on screen.
                View view = getView();
                if (view != null) view.post(this::hideStockPasswordDialog);
                return;
            }
            Fragment stock = fragments.findFragmentByTag(STOCK_PASSWORD_DIALOG_TAG);
            if (stock instanceof DialogFragment) {
                Dialog dialog = ((DialogFragment) stock).getDialog();
                if (dialog != null) dialog.hide();
            }
        }

        @SuppressLint("RestrictedApi")
        void submitPassword(@NonNull String password) {
            getDocumentViewModel().loadDocument$pdf_viewer_fragment(getDocumentUri(), password);
        }

        @Override
        public void onLoadDocumentSuccess(@NonNull PdfDocument document) {
            super.onLoadDocumentSuccess(document);
            PdfReaderActivity host = host();
            if (host != null && readerView != null) {
                host.onDocumentLoaded(readerView, document.getPageCount());
            }
        }

        @Override
        public void onLoadDocumentError(@NonNull Throwable error) {
            super.onLoadDocumentError(error);
            PdfReaderActivity host = host();
            if (host != null) host.onDocumentFailed();
        }

        @OptIn(markerClass = ExperimentalPdfApi.class)
        @Override
        public void onPdfViewCreated(@NonNull PdfView pdfView) {
            super.onPdfViewCreated(pdfView);
            PdfReaderAccessibilityGuard.install(pdfView);
            readerView = pdfView;
            setToolboxVisible(false);
            pdfView.addOnViewportChangedListener(new PdfView.OnViewportChangedListener() {
                @Override
                public void onViewportChanged(
                        int firstVisiblePage,
                        int visiblePagesCount,
                        @NonNull SparseArray<RectF> visiblePageAreas,
                        float zoomLevel) {
                    PdfReaderActivity host = host();
                    if (host != null) host.onPageChanged(pdfView, firstVisiblePage);
                }
            });
            PdfReaderActivity host = host();
            if (host != null) host.onPdfViewReady(pdfView);
        }

        /** Immersive mode would hide the reader's own bar mid-scroll. Keep the chrome steady. */
        @Override
        public void onRequestImmersiveMode(boolean enterImmersive) {
            // Deliberately not forwarded.
        }
    }
}
