import PDFKit
import UIKit

enum PdfChefReaderResult {
    case closed
    case tool(String)
    case batched(Int)
}

/// PDF Chef colours from assets/design-tokens.css (light / dark), so the native reader
/// looks like the in-app Read PDF screen and not like a system viewer.
enum PdfChefBrand {
    static let paper = color(light: 0xFAF7F2, dark: 0x14120F)        // --surface-canvas
    static let sunken = color(light: 0xF2EDE5, dark: 0x24201B)       // --surface-sunken
    static let raised = color(light: 0xFFFFFF, dark: 0x1C1915)       // --surface-raised
    static let hairline = color(light: 0xE6DFD4, dark: 0x332D25)     // --border-hairline
    static let ink = color(light: 0x1D1A16, dark: 0xF4EEE4)          // --text-primary
    static let inkSecondary = color(light: 0x57504A, dark: 0xBFB4A5) // --text-secondary
    static let inkTertiary = color(light: 0x6F665C, dark: 0x9E9385)  // --text-tertiary
    static let accent = color(light: 0xC23A22, dark: 0xC9402A)       // --accent-rest (fills)
    static let accentText = color(light: 0xA93119, dark: 0xFF8A70)   // --accent-text (4.5:1 as text)
    static let accentQuiet = color(light: 0xFBE9E3, dark: 0x3A2018)  // --accent-quiet
    static let onAccentQuiet = color(light: 0x8A2814, dark: 0xFFC2B2) // --accent-on-quiet
    static let dangerText = color(light: 0xA3301C, dark: 0xFF9F88)   // --status-danger-text

    /// The web app's display face (--font-display, Iowan Old Style 600) for the file name.
    static func displayFont(size: CGFloat) -> UIFont {
        UIFont(name: "IowanOldStyle-Bold", size: size) ?? .systemFont(ofSize: size, weight: .semibold)
    }

    private static func color(light: UInt32, dark: UInt32) -> UIColor {
        UIColor { traits in
            let value = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((value >> 16) & 0xFF) / 255,
                green: CGFloat((value >> 8) & 0xFF) / 255,
                blue: CGFloat(value & 0xFF) / 255,
                alpha: 1
            )
        }
    }
}

/// The reader's file name. The bar sizes its title with no width limit and drops a title
/// wider than the room between its buttons, so this label reports at most `maxWidth` (the
/// room the reader measures) and a long name shortens in the middle instead.
private final class PdfChefTitleLabel: UILabel {
    var maxWidth: CGFloat = .greatestFiniteMagnitude {
        didSet { invalidateIntrinsicContentSize() }
    }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        let full = super.sizeThatFits(size)
        return CGSize(width: min(full.width, maxWidth), height: full.height)
    }

    override var intrinsicContentSize: CGSize {
        let full = super.intrinsicContentSize
        return CGSize(width: min(full.width, maxWidth), height: full.height)
    }
}

/// A label on a capsule, for the page count between Previous and Next. The page count is also
/// the button that opens "Go to"; the match count stays a plain label.
private final class PdfChefPillLabel: UIControl {
    let label = UILabel()
    /// The capsule is drawn inside a 44-point control, so it looks the same and is easy to hit.
    private let capsule = UIView()
    private let chevron = UIImageView(image: UIImage(
        systemName: "chevron.down",
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 9, weight: .semibold)
    ))
    private var labelLeading: NSLayoutConstraint?
    private var labelTrailing: NSLayoutConstraint?
    private var chevronTrailing: NSLayoutConstraint?

    var isButton = false {
        didSet {
            guard isButton != oldValue else { return }
            applyButton()
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        capsule.backgroundColor = PdfChefBrand.accentQuiet
        // Touches belong to the control, not to the views it draws.
        capsule.isUserInteractionEnabled = false
        label.textColor = PdfChefBrand.onAccentQuiet
        chevron.tintColor = PdfChefBrand.onAccentQuiet
        chevron.setContentHuggingPriority(.required, for: .horizontal)
        chevron.setContentCompressionResistancePriority(.required, for: .horizontal)
        for view in [capsule, label, chevron] { view.translatesAutoresizingMaskIntoConstraints = false }
        addSubview(capsule)
        capsule.addSubview(label)
        capsule.addSubview(chevron)
        let leading = label.leadingAnchor.constraint(equalTo: capsule.leadingAnchor, constant: 14)
        labelLeading = leading
        labelTrailing = label.trailingAnchor.constraint(equalTo: capsule.trailingAnchor, constant: -14)
        chevronTrailing = chevron.trailingAnchor.constraint(equalTo: capsule.trailingAnchor, constant: -8)
        // Below the priority of Previous and Next, which keep their full words.
        let width = widthAnchor.constraint(greaterThanOrEqualToConstant: 44)
        width.priority = .defaultHigh
        NSLayoutConstraint.activate([
            capsule.leadingAnchor.constraint(equalTo: leadingAnchor),
            capsule.trailingAnchor.constraint(equalTo: trailingAnchor),
            capsule.centerYAnchor.constraint(equalTo: centerYAnchor),
            capsule.topAnchor.constraint(greaterThanOrEqualTo: topAnchor),
            capsule.heightAnchor.constraint(greaterThanOrEqualToConstant: 36),
            heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            width,
            leading,
            label.topAnchor.constraint(equalTo: capsule.topAnchor, constant: 8),
            label.bottomAnchor.constraint(equalTo: capsule.bottomAnchor, constant: -8),
            chevron.leadingAnchor.constraint(equalTo: label.trailingAnchor, constant: 3),
            chevron.centerYAnchor.constraint(equalTo: label.centerYAnchor)
        ])
        applyButton()
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (self: Self, _: UITraitCollection) in
            self.applyButton()
        }
    }

    /// The chevron takes most of its room from the capsule's own padding. At the accessibility
    /// text sizes the bar has no room to spare and the page count keeps all of it.
    private func applyButton() {
        let showsChevron = isButton && !traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        chevron.isHidden = !showsChevron
        labelLeading?.constant = showsChevron ? 12 : 14
        // One goes before the other comes, so the two are never both on.
        if showsChevron {
            labelTrailing?.isActive = false
            chevronTrailing?.isActive = true
        } else {
            chevronTrailing?.isActive = false
            labelTrailing?.isActive = true
        }
        isUserInteractionEnabled = isButton
        // As a button the whole pill is one element; as a label, VoiceOver reads the text itself.
        isAccessibilityElement = isButton
        accessibilityTraits = isButton ? [.button, .updatesFrequently] : .none
    }

    override var isHighlighted: Bool {
        didSet { capsule.alpha = isHighlighted ? 0.6 : 1 }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        capsule.layer.cornerRadius = capsule.bounds.height / 2
    }
}

/// The reader's navigation controller: the status bar and home indicator follow the reader,
/// so full-screen reading can hide them.
final class PdfChefReaderNavigationController: UINavigationController {
    override var childForStatusBarHidden: UIViewController? { topViewController }
    override var childForHomeIndicatorAutoHidden: UIViewController? { topViewController }
}

/// Native, file-backed PDF reader. PDFKit tiles visible pages instead of copying
/// the complete retained file through the Capacitor bridge.
final class PdfChefReaderViewController: UIViewController, UISearchResultsUpdating, PDFDocumentDelegate, UIGestureRecognizerDelegate {
    /// Matches kept, highlighted and stepped through; the count still covers every match.
    private static let maximumHighlightedSearchMatches = 1000
    /// Every match is yellow and the current one orange (Play reviews, Dec 2026: "highlight
    /// search results"), so the current match stands out among the others.
    private static let matchColor = UIColor.systemYellow.withAlphaComponent(0.45)
    private static let currentMatchColor = UIColor.systemOrange.withAlphaComponent(0.6)
    private static let maximumToolHandoffBytes: Int64 = 200 * 1024 * 1024
    /// Shared by every reader the app opens, so a PDF opens again on the page it was left on.
    private static var readingPlaces = PdfChefReadingPlaces()
    /// "Page by page" instead of the long scroll, as last chosen in "Go to".
    static let pageByPageKey = "PdfChefReaderPageByPage"
    private static var readsPageByPage: Bool {
        get { UserDefaults.standard.bool(forKey: pageByPageKey) }
        set { UserDefaults.standard.set(newValue, forKey: pageByPageKey) }
    }
    /// Mirrors VIEWER_TOOL_PATHS in components/Tools/ViewPDF.tsx.
    nonisolated static let tools: [(title: String, path: String)] = [
        ("Compress PDF", "/compress"),
        ("Merge PDF", "/merge"),
        ("Split PDF", "/split"),
        ("Edit PDF", "/edit"),
        ("Make Fillable", "/make-fillable"),
        ("Sign PDF", "/sign"),
        ("Watermark PDF", "/watermark"),
        ("Protect PDF", "/protect"),
        ("Unlock PDF", "/unlock"),
        ("Delete Pages", "/delete-pages"),
        ("Remove Blank Pages", "/remove-blank-pages"),
        ("Page Numbers", "/page-numbers"),
        ("Header & Footer", "/header-footer"),
        ("Reorder Pages", "/reorder"),
        ("Rotate Pages", "/rotate"),
        ("Crop", "/crop"),
        ("Flatten PDF", "/flatten"),
        ("Extract Pages", "/extract"),
        ("Extract Images", "/extract-images"),
        ("PDF to Image", "/pdf-to-jpg"),
        ("PDF to Word", "/pdf-to-word"),
        ("Extract Text", "/ocr"),
        ("Document Info", "/metadata"),
        ("Remove Hidden Info", "/remove-metadata"),
        ("Remove Comments", "/remove-annotations"),
        ("Clean Up", "/sanitize"),
        ("Repair PDF", "/repair"),
        ("Compare Summary", "/compare")
    ]

    private let documentURL: URL
    private let displayName: String
    private let documentSizeBytes: Int64
    private let contentHash: String
    private let shareDocument: (UIViewController) -> Void
    private let canVerifySignatures: Bool
    private let verifySignatures: (UIViewController) -> Void
    private let prepareLargeDocument: (
        PdfChefPdfBatchCancellationToken,
        @escaping (PdfChefPdfBatchProgress) -> Void,
        @escaping (Result<Int, Error>) -> Void
    ) -> Void
    private let onFinished: (PdfChefReaderResult) -> Void

    private let pdfView = PDFView()
    /// Lies over the scrolling pages while the PDF is read page by page.
    private var paged: PdfChefReaderPagedViewController?
    private let pagePill = PdfChefPillLabel()
    private var pageLabel: UILabel { pagePill.label }
    private let previousPageButton = UIButton(type: .system)
    private let nextPageButton = UIButton(type: .system)
    private let statusStack = UIStackView()
    private let statusTitle = UILabel()
    private let statusDetail = UILabel()
    private let statusActivity = UIActivityIndicatorView(style: .medium)
    private let retryButton = UIButton(type: .system)
    private let cancelBatchButton = UIButton(type: .system)
    private let previousMatchButton = UIButton(type: .system)
    private let nextMatchButton = UIButton(type: .system)
    private let matchPill = PdfChefPillLabel()
    private var pageToolbarItems: [UIBarButtonItem] = []
    private var searchToolbarItems: [UIBarButtonItem] = []
    /// The match shown now, an index into searchMatches on the main thread.
    private var searchIndex = 0
    private var shownMatches: [PDFSelection] = []
    private var shownMatchCount = 0
    private var isFullScreen = false
    private let pageTap = UITapGestureRecognizer()
    private let searchController = UISearchController(searchResultsController: nil)
    private var document: PDFDocument?
    private var bookmarks: [PdfChefReaderBookmark] = []
    /// The page the last jump from "Go to" left.
    private var backPage: Int?
    /// The page the reader was last sent to, and where the screen's corner then was on that page.
    private var arrival: (page: Int, corner: CGPoint)?
    private var searchGeneration = 0
    private var searchWorkItem: DispatchWorkItem?
    private var searchMatches: [PDFSelection] = []
    private var searchMatchCount = 0
    private var activeSearchGeneration: Int?
    private let searchStateLock = NSLock()
    private var loadGeneration = 0
    private var finished = false
    private var hasAppeared = false
    private var firstPagePending = true
    private var batchCancellation: PdfChefPdfBatchCancellationToken?
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
    private var furthestPreparedPage = 0

    init(
        documentURL: URL,
        displayName: String,
        documentSizeBytes: Int64,
        contentHash: String,
        shareDocument: @escaping (UIViewController) -> Void,
        canVerifySignatures: Bool,
        verifySignatures: @escaping (UIViewController) -> Void,
        prepareLargeDocument: @escaping (
            PdfChefPdfBatchCancellationToken,
            @escaping (PdfChefPdfBatchProgress) -> Void,
            @escaping (Result<Int, Error>) -> Void
        ) -> Void,
        onFinished: @escaping (PdfChefReaderResult) -> Void
    ) {
        self.documentURL = documentURL
        self.displayName = displayName
        self.documentSizeBytes = documentSizeBytes
        self.contentHash = contentHash
        self.shareDocument = shareDocument
        self.canVerifySignatures = canVerifySignatures
        self.verifySignatures = verifySignatures
        self.prepareLargeDocument = prepareLargeDocument
        self.onFinished = onFinished
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    deinit {
        searchWorkItem?.cancel()
        NotificationCenter.default.removeObserver(self)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = displayName
        navigationItem.titleView = makeTitleView()
        view.backgroundColor = PdfChefBrand.paper
        // Cursor, selection and alert buttons take the accent; text buttons use its text step.
        view.tintColor = PdfChefBrand.accentText
        navigationItem.largeTitleDisplayMode = .never
        let close = UIBarButtonItem(
            title: localized("Close"),
            style: .plain,
            target: self,
            action: #selector(close)
        )
        // Like the in-app reader: plain actions in ink, Tools as the one accent button.
        close.tintColor = PdfChefBrand.ink
        navigationItem.leftBarButtonItem = close
        let tools = UIBarButtonItem(title: localized("Tools"), style: .done, target: self, action: #selector(showTools))
        tools.accessibilityLabel = localized("PDF Tools")
        if #available(iOS 26.0, *) {
            tools.style = .prominent
            tools.tintColor = PdfChefBrand.accent
        } else {
            tools.tintColor = PdfChefBrand.accentText
        }
        let share = UIBarButtonItem(
            image: UIImage(systemName: "square.and.arrow.up"),
            style: .plain,
            target: self,
            action: #selector(share)
        )
        share.accessibilityLabel = localized("Share PDF")
        share.tintColor = PdfChefBrand.ink
        navigationItem.rightBarButtonItems = [tools, share]
        applyBarColours()

        configureReader()
        configurePageBar()
        configureStatus()
        configureSearch()
        loadDocument()
    }

    /// Alerts and the Tools sheet do not inherit the reader's tint, so give them the accent here.
    override func present(_ viewControllerToPresent: UIViewController, animated flag: Bool, completion: (() -> Void)? = nil) {
        if let alert = viewControllerToPresent as? UIAlertController {
            alert.view.tintColor = PdfChefBrand.accentText
        }
        super.present(viewControllerToPresent, animated: flag, completion: completion)
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        applyToolbarColours()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        navigationController?.setToolbarHidden(isFullScreen, animated: false)
        waitForDoubleTaps(in: pdfView)
        hasAppeared = true
        settleFirstPage()
        fitTitleToBar()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updateZoomBounds()
        fitTitleToBar()
    }

    /// Gives the file name the room between the bar's top-row buttons (Close on one side,
    /// Share and Tools on the other), less a gap on each side.
    private func fitTitleToBar() {
        guard let bar = navigationController?.navigationBar,
              let label = navigationItem.titleView as? PdfChefTitleLabel else { return }
        var frames: [CGRect] = []
        func collect(_ view: UIView) {
            // The bar may wrap the title in a control of its own; that one is not a button.
            for sub in view.subviews where !sub.isHidden && sub.alpha > 0 && !label.isDescendant(of: sub) {
                if sub is UIControl, sub.bounds.width > 0 {
                    frames.append(sub.convert(sub.bounds, to: bar))
                } else {
                    collect(sub)
                }
            }
        }
        collect(bar)
        guard let topRow = frames.map(\.midY).min() else { return }
        let row = frames.filter { abs($0.midY - topRow) < 12 }
        let gap: CGFloat = 12
        let leading = row.filter { $0.midX < bar.bounds.midX }.map(\.maxX).max() ?? bar.layoutMargins.left
        let trailing = row.filter { $0.midX >= bar.bounds.midX }.map(\.minX).min()
            ?? bar.bounds.width - bar.layoutMargins.right
        let room = max(0, (trailing - leading - 2 * gap).rounded(.down))
        guard abs(label.maxWidth - room) >= 1 else { return }
        label.maxWidth = room
        bar.setNeedsLayout()
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        settleFirstPage()
    }

    /// A reader opened while the app is still coming to the front (a PDF from another app)
    /// can lay the document out before its bars have their final size, which left page 1
    /// far below the search field. Until the reader has appeared with its document, page 1
    /// is put back at the top after each layout change. A PDF read earlier goes on to the page
    /// it was left on in the same step, so the two never pull against each other.
    private func settleFirstPage() {
        guard firstPagePending, pdfView.document != nil else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.firstPagePending, !self.finished, self.pdfView.document != nil else { return }
            self.view.layoutIfNeeded()
            self.pdfView.goToFirstPage(nil)
            if let document = self.document, document.pageCount > 0, let page = document.page(at: 0) {
                self.arrived(at: page, number: 1)
            }
            if let placeKey = self.placeKey, let place = Self.readingPlaces.page(for: placeKey) {
                self.show(page: place)
            }
            if self.hasAppeared { self.firstPagePending = false }
            self.pageChanged()
        }
    }

    /// What this PDF's reading place is kept under: its content's hash, which the document store
    /// already has, so the same file is known again however it was opened. No place is kept for a
    /// PDF with a password or any other encryption.
    private var placeKey: String? {
        guard let document, !document.isEncrypted else { return nil }
        return contentHash
    }

    private func rememberPlace() {
        // Until the first page has settled the reader is not yet where the person left it.
        guard !firstPagePending, !finished, let placeKey, let page = pageBeingRead() else { return }
        Self.readingPlaces.remember(page, for: placeKey)
    }

    /// Puts a page at the top of the screen, or a place on it when there is one.
    private func show(page number: Int, point: CGPoint? = nil) {
        guard let document, number >= 1, number <= document.pageCount,
              let page = document.page(at: number - 1) else { return }
        if let paged {
            paged.turn(to: number - 1, animated: !firstPagePending)
            return
        }
        if let point {
            pdfView.go(to: PDFDestination(page: page, at: point))
        } else {
            pdfView.go(to: page)
        }
        arrived(at: page, number: number)
    }

    private func arrived(at page: PDFPage, number: Int) {
        arrival = (page: number, corner: pdfView.convert(CGPoint.zero, to: page))
    }

    /// The page being read, from 1. PDFKit goes by the middle of the screen, which with short
    /// pages, or at the end of a file, can be another page than the one the reader was just sent
    /// to. That page counts until the reader moves; without this, the place kept for a file of
    /// slides would move on by a page each time it is opened.
    private func pageBeingRead() -> Int? {
        if let paged { return paged.page + 1 }
        guard let document, let current = pdfView.currentPage else { return nil }
        if let arrival, let page = document.page(at: arrival.page - 1) {
            let corner = pdfView.convert(CGPoint.zero, to: page)
            if abs(corner.x - arrival.corner.x) < 4, abs(corner.y - arrival.corner.y) < 4 {
                return arrival.page
            }
            self.arrival = nil
        }
        return max(0, document.index(for: current)) + 1
    }

    /// The file name in the display face. Long button words (German "Schließen", "Werkzeuge")
    /// leave little room, and the bar then hid the plain title; this label shortens in the
    /// middle instead, so the start and the ".pdf" of the name stay visible.
    private func makeTitleView() -> PdfChefTitleLabel {
        let label = PdfChefTitleLabel()
        label.text = displayName
        label.font = PdfChefBrand.displayFont(size: 17)
        label.textColor = PdfChefBrand.ink
        label.lineBreakMode = .byTruncatingMiddle
        label.accessibilityTraits.insert(.header)
        label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return label
    }

    /// Paper bars with a hairline edge and the file name in the display face.
    private func applyBarColours() {
        let bar = UINavigationBarAppearance()
        bar.configureWithOpaqueBackground()
        bar.backgroundColor = PdfChefBrand.paper
        bar.shadowColor = PdfChefBrand.hairline
        bar.titleTextAttributes = [
            .foregroundColor: PdfChefBrand.ink,
            .font: PdfChefBrand.displayFont(size: 17)
        ]
        navigationItem.standardAppearance = bar
        navigationItem.compactAppearance = bar
        navigationItem.scrollEdgeAppearance = bar
        navigationItem.compactScrollEdgeAppearance = bar
    }

    private func applyToolbarColours() {
        guard let toolbar = navigationController?.toolbar else { return }
        let appearance = UIToolbarAppearance()
        appearance.configureWithOpaqueBackground()
        appearance.backgroundColor = PdfChefBrand.paper
        appearance.shadowColor = PdfChefBrand.hairline
        toolbar.standardAppearance = appearance
        toolbar.compactAppearance = appearance
        toolbar.scrollEdgeAppearance = appearance
        toolbar.compactScrollEdgeAppearance = appearance
    }

    /// Previous and Next as raised capsules with a hairline edge, readable over any page.
    private static func pageButtonConfiguration(title: String, systemImage: String, trailing: Bool) -> UIButton.Configuration {
        var configuration = UIButton.Configuration.plain()
        configuration.title = title
        configuration.image = UIImage(systemName: systemImage)
        configuration.imagePlacement = trailing ? .trailing : .leading
        configuration.imagePadding = 4
        configuration.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(textStyle: .subheadline)
        configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
            var attributes = attributes
            attributes.font = .preferredFont(forTextStyle: .subheadline)
            return attributes
        }
        // One line: German "Nächste" broke into "Näch-" and "ste" when the bar ran short.
        configuration.titleLineBreakMode = .byTruncatingTail
        configuration.cornerStyle = .capsule
        configuration.background.backgroundColor = PdfChefBrand.raised
        configuration.background.strokeColor = PdfChefBrand.hairline
        configuration.background.strokeWidth = 1
        configuration.baseForegroundColor = PdfChefBrand.ink
        configuration.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 14, bottom: 8, trailing: 14)
        return configuration
    }

    private static func keepPageButtonColours(_ button: UIButton) {
        button.configurationUpdateHandler = { button in
            guard var configuration = button.configuration else { return }
            configuration.baseForegroundColor = button.isEnabled ? PdfChefBrand.ink : PdfChefBrand.inkTertiary
            configuration.background.backgroundColor = PdfChefBrand.raised
            button.configuration = configuration
        }
    }

    private func configureReader() {
        pdfView.translatesAutoresizingMaskIntoConstraints = false
        pdfView.autoScales = true
        pdfView.displayMode = .singlePageContinuous
        pdfView.displayDirection = .vertical
        pdfView.displaysPageBreaks = true
        pdfView.pageShadowsEnabled = false
        pdfView.pageBreakMargins = UIEdgeInsets(top: 8, left: 8, bottom: 8, right: 8)
        pdfView.backgroundColor = PdfChefBrand.sunken
        view.addSubview(pdfView)
        NSLayoutConstraint.activate([
            pdfView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            pdfView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            // Pages start below the bars. Under them, PDFView redid its own top inset each time
            // the search field opened and closed, and page 1 came back far below the field.
            pdfView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            // Pages end above the page bar, so the bar sits on the reader's paper and no
            // page text shows blurred behind Previous, the page count and Next.
            pdfView.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor)
        ])
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(pageChanged),
            name: .PDFViewPageChanged,
            object: pdfView
        )
        // A tap on the page shows or hides the bars (Play review, Nov 2026: "full screen view").
        // PDFKit's own taps (links, double-tap zoom) keep working beside it.
        pageTap.addTarget(self, action: #selector(pageTapped(_:)))
        pageTap.delegate = self
        pageTap.cancelsTouchesInView = false
        pdfView.addGestureRecognizer(pageTap)
    }

    /// Lets a double tap zoom without also counting as a single tap first.
    private func waitForDoubleTaps(in view: UIView) {
        for recognizer in view.gestureRecognizers ?? [] {
            if let tap = recognizer as? UITapGestureRecognizer, tap !== pageTap, tap.numberOfTapsRequired == 2 {
                pageTap.require(toFail: tap)
            }
        }
        view.subviews.forEach(waitForDoubleTaps(in:))
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        gestureRecognizer === pageTap
    }

    @objc private func pageTapped(_ tap: UITapGestureRecognizer) {
        guard tap.state == .ended, !searchFieldTookTap() else { return }
        let location = tap.location(in: pdfView)
        // A tap on a link or a form field belongs to it; PDFKit follows the link.
        if let page = pdfView.page(for: location, nearest: false),
           let annotation = page.annotation(at: pdfView.convert(location, to: page)) {
            let kind = (annotation.type ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            if kind == "Link" || kind == "Widget" || annotation.url != nil || annotation.action != nil { return }
        }
        toggleFullScreen()
    }

    /// While a search is open, a tap on the page only puts the keyboard away.
    private func searchFieldTookTap() -> Bool {
        guard searchController.isActive else { return false }
        searchController.searchBar.searchTextField.resignFirstResponder()
        return true
    }

    private func toggleFullScreen() {
        guard pdfView.document != nil, !pdfView.isHidden, batchCancellation == nil else { return }
        setFullScreen(!isFullScreen)
    }

    // MARK: Page by page

    /// Shows the PDF in the way last chosen, on the page being read.
    private func applyReadingView() {
        guard let document, !document.isLocked else { return }
        if Self.readsPageByPage, document.pageCount > 1 {
            guard paged == nil else { return }
            let page = (pageBeingRead() ?? 1) - 1
            let rightToLeft = view.effectiveUserInterfaceLayoutDirection == .rightToLeft
            let paged = PdfChefReaderPagedViewController(document: document, page: page, rightToLeft: rightToLeft)
            paged.onPage = { [weak self] in self?.pageChanged() }
            paged.onTap = { [weak self] in
                guard let self, !self.searchFieldTookTap() else { return }
                self.toggleFullScreen()
            }
            paged.onLink = { [weak self] number in self?.go(to: .page(number)) }
            addChild(paged)
            paged.view.translatesAutoresizingMaskIntoConstraints = false
            paged.view.isHidden = pdfView.isHidden
            view.insertSubview(paged.view, aboveSubview: pdfView)
            NSLayoutConstraint.activate([
                paged.view.leadingAnchor.constraint(equalTo: pdfView.leadingAnchor),
                paged.view.trailingAnchor.constraint(equalTo: pdfView.trailingAnchor),
                paged.view.topAnchor.constraint(equalTo: pdfView.topAnchor),
                paged.view.bottomAnchor.constraint(equalTo: pdfView.bottomAnchor)
            ])
            paged.didMove(toParent: self)
            pdfView.accessibilityElementsHidden = true
            self.paged = paged
        } else if let paged {
            let page = paged.page + 1
            removePaged()
            show(page: page)
        }
        if !shownMatches.isEmpty { showMatch(at: searchIndex) }
        pageChanged()
    }

    private func removePaged() {
        guard let paged else { return }
        self.paged = nil
        paged.willMove(toParent: nil)
        paged.view.removeFromSuperview()
        paged.removeFromParent()
        pdfView.accessibilityElementsHidden = false
    }

    private func setPagesHidden(_ hidden: Bool) {
        pdfView.isHidden = hidden
        paged?.view.isHidden = hidden
    }

    private var canGoBack: Bool { paged.map { $0.page > 0 } ?? pdfView.canGoToPreviousPage }
    private var canGoOn: Bool {
        paged.map { $0.page < (document?.pageCount ?? 0) - 1 } ?? pdfView.canGoToNextPage
    }

    /// Full-screen reading: the bars, the status bar and the home indicator go away and the
    /// page takes the screen. A tap on the page brings them back.
    private func setFullScreen(_ enabled: Bool) {
        guard enabled != isFullScreen, let navigation = navigationController else { return }
        if enabled, searchController.isActive { searchController.isActive = false }
        isFullScreen = enabled
        let animated = !UIAccessibility.isReduceMotionEnabled
        navigation.setNavigationBarHidden(enabled, animated: animated)
        navigation.setToolbarHidden(enabled, animated: animated)
        UIView.animate(withDuration: animated ? 0.2 : 0) {
            self.setNeedsStatusBarAppearanceUpdate()
            self.setNeedsUpdateOfHomeIndicatorAutoHidden()
        }
        UIAccessibility.post(notification: .layoutChanged, argument: paged?.view ?? pdfView)
    }

    override var prefersStatusBarHidden: Bool { isFullScreen }
    override var prefersHomeIndicatorAutoHidden: Bool { isFullScreen }
    override var preferredStatusBarUpdateAnimation: UIStatusBarAnimation { .fade }

    /// VoiceOver's escape gesture leaves full screen first, then closes nothing else.
    override func accessibilityPerformEscape() -> Bool {
        guard isFullScreen else { return false }
        setFullScreen(false)
        return true
    }

    /// Rotation keeps the page and the zoom: the place on the page is restored after the new
    /// size is laid out, and a zoomed-in page stays as zoomed relative to its new width
    /// (Play review, Aug 2026: "when I rotate my phone ... the PDF goes back to page 1").
    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        let destination = pdfView.document == nil ? nil : pdfView.currentDestination
        let fit = pdfView.scaleFactorForSizeToFit
        let zoomRatio = fit > 0 ? pdfView.scaleFactor / fit : 1
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
            guard let self, self.pdfView.document != nil else { return }
            self.view.layoutIfNeeded()
            self.updateZoomBounds()
            let newFit = self.pdfView.scaleFactorForSizeToFit
            if zoomRatio > 1.01, newFit > 0 {
                self.pdfView.scaleFactor = min(newFit * zoomRatio, self.pdfView.maxScaleFactor)
            } else {
                self.pdfView.autoScales = true
            }
            if let destination { self.pdfView.go(to: destination) }
        }
    }

    private func configurePageBar() {
        previousPageButton.configuration = Self.pageButtonConfiguration(
            title: localized("Previous"),
            systemImage: "chevron.backward",
            trailing: false
        )
        Self.keepPageButtonColours(previousPageButton)
        previousPageButton.addTarget(self, action: #selector(previousPage), for: .touchUpInside)
        previousPageButton.accessibilityLabel = localized("Previous page")
        previousPageButton.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        previousPageButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true

        nextPageButton.configuration = Self.pageButtonConfiguration(
            title: localized("Next"),
            systemImage: "chevron.forward",
            trailing: true
        )
        Self.keepPageButtonColours(nextPageButton)
        nextPageButton.addTarget(self, action: #selector(nextPage), for: .touchUpInside)
        nextPageButton.accessibilityLabel = localized("Next page")
        nextPageButton.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        nextPageButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true

        pageLabel.font = .preferredFont(forTextStyle: .subheadline)
        pageLabel.adjustsFontForContentSizeCategory = true
        pageLabel.textAlignment = .center
        // Previous and Next keep their full words; when the bar runs short the page count
        // gives way first, with smaller text before it shortens.
        pageLabel.adjustsFontSizeToFitWidth = true
        pageLabel.minimumScaleFactor = 0.75
        for button in [previousPageButton, nextPageButton] {
            button.translatesAutoresizingMaskIntoConstraints = false
            button.setContentCompressionResistancePriority(.required, for: .horizontal)
            button.setContentHuggingPriority(.required, for: .horizontal)
        }
        pagePill.translatesAutoresizingMaskIntoConstraints = false
        pagePill.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        pageLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        pageLabel.accessibilityTraits.insert(.updatesFrequently)
        pagePill.addTarget(self, action: #selector(showGoTo), for: .touchUpInside)
        let pageItems = [
            UIBarButtonItem(customView: previousPageButton),
            UIBarButtonItem(customView: pagePill),
            UIBarButtonItem(customView: nextPageButton)
        ]
        if #available(iOS 26.0, *) {
            // The capsules draw their own background; no glass behind them.
            pageItems.forEach { $0.hidesSharedBackground = true }
        }
        pageToolbarItems = [
            pageItems[0],
            UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil),
            pageItems[1],
            UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil),
            pageItems[2]
        ]
        toolbarItems = pageToolbarItems
        configureMatchBar()
    }

    /// While a search has matches the bottom bar steps through them instead of the pages:
    /// Previous, "3 of 12", Next.
    private func configureMatchBar() {
        previousMatchButton.configuration = Self.pageButtonConfiguration(
            title: localized("Previous"),
            systemImage: "chevron.up",
            trailing: false
        )
        Self.keepPageButtonColours(previousMatchButton)
        previousMatchButton.addTarget(self, action: #selector(previousMatch), for: .touchUpInside)
        nextMatchButton.configuration = Self.pageButtonConfiguration(
            title: localized("Next"),
            systemImage: "chevron.down",
            trailing: true
        )
        Self.keepPageButtonColours(nextMatchButton)
        nextMatchButton.addTarget(self, action: #selector(nextMatch), for: .touchUpInside)
        for button in [previousMatchButton, nextMatchButton] {
            button.translatesAutoresizingMaskIntoConstraints = false
            button.setContentCompressionResistancePriority(.required, for: .horizontal)
            button.setContentHuggingPriority(.required, for: .horizontal)
            button.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
            button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        }
        matchPill.label.font = .preferredFont(forTextStyle: .subheadline)
        matchPill.label.adjustsFontForContentSizeCategory = true
        matchPill.label.textAlignment = .center
        matchPill.label.adjustsFontSizeToFitWidth = true
        matchPill.label.minimumScaleFactor = 0.75
        matchPill.label.accessibilityTraits.insert(.updatesFrequently)
        matchPill.translatesAutoresizingMaskIntoConstraints = false
        matchPill.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let items = [
            UIBarButtonItem(customView: previousMatchButton),
            UIBarButtonItem(customView: matchPill),
            UIBarButtonItem(customView: nextMatchButton)
        ]
        if #available(iOS 26.0, *) {
            items.forEach { $0.hidesSharedBackground = true }
        }
        searchToolbarItems = [
            items[0],
            UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil),
            items[1],
            UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil),
            items[2]
        ]
    }

    /// Brings the match into the middle of the screen rather than against the top bar.
    private func scrollToMatch(_ match: PDFSelection) {
        guard let page = match.pages.first else {
            pdfView.go(to: match)
            return
        }
        let bounds = match.bounds(for: page)
        let scale = max(pdfView.scaleFactor, 0.01)
        let margin = pdfView.bounds.height / scale / 3
        pdfView.go(to: bounds.insetBy(dx: 0, dy: -margin), on: page)
    }

    @objc private func previousMatch() { showMatch(at: searchIndex - 1) }
    @objc private func nextMatch() { showMatch(at: searchIndex + 1) }

    /// Colours every match, the current one apart, and moves the page to it.
    private func showMatch(at requested: Int) {
        guard !shownMatches.isEmpty else { return }
        let count = shownMatches.count
        searchIndex = ((requested % count) + count) % count
        // PDFKit keeps drawing a selection in the colour it had when it was handed over, so each
        // step hands over fresh copies with the new colours.
        let coloured = shownMatches.enumerated().map { index, match -> PDFSelection in
            let copy = (match.copy() as? PDFSelection) ?? match
            copy.color = index == searchIndex ? Self.currentMatchColor : Self.matchColor
            return copy
        }
        pdfView.highlightedSelections = nil
        pdfView.highlightedSelections = coloured
        if let paged {
            paged.show(matches: shownMatches, current: searchIndex, color: Self.matchColor, currentColor: Self.currentMatchColor)
        } else {
            scrollToMatch(shownMatches[searchIndex])
        }
        let position = searchIndex + 1
        matchPill.label.text = localized("%lld of %lld", position, count)
        matchPill.label.accessibilityLabel = localized("%lld of %lld", position, shownMatchCount)
        previousMatchButton.isEnabled = count > 1
        nextMatchButton.isEnabled = count > 1
        if toolbarItems?.first !== searchToolbarItems.first {
            setToolbarItems(searchToolbarItems, animated: false)
        }
    }

    private func configureStatus() {
        statusStack.axis = .vertical
        statusStack.alignment = .center
        statusStack.spacing = 10
        statusStack.isLayoutMarginsRelativeArrangement = true
        statusStack.layoutMargins = UIEdgeInsets(top: 20, left: 24, bottom: 20, right: 24)
        statusStack.backgroundColor = PdfChefBrand.raised
        statusStack.layer.cornerRadius = 16
        statusStack.layer.borderWidth = 1
        statusStack.layer.borderColor = PdfChefBrand.hairline.resolvedColor(with: traitCollection).cgColor
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _: UITraitCollection) in
            self.statusStack.layer.borderColor = PdfChefBrand.hairline.resolvedColor(with: self.traitCollection).cgColor
        }
        statusStack.translatesAutoresizingMaskIntoConstraints = false
        statusStack.isHidden = true

        statusTitle.font = .preferredFont(forTextStyle: .headline)
        statusTitle.adjustsFontForContentSizeCategory = true
        statusTitle.textAlignment = .center
        statusTitle.textColor = PdfChefBrand.ink
        statusDetail.font = .preferredFont(forTextStyle: .subheadline)
        statusDetail.adjustsFontForContentSizeCategory = true
        statusDetail.textColor = PdfChefBrand.inkSecondary
        statusDetail.textAlignment = .center
        statusDetail.numberOfLines = 0
        statusActivity.color = PdfChefBrand.inkSecondary
        retryButton.configuration = .filled()
        retryButton.configuration?.title = localized("Retry")
        retryButton.configuration?.baseBackgroundColor = PdfChefBrand.accent
        retryButton.configuration?.baseForegroundColor = .white
        retryButton.configuration?.cornerStyle = .capsule
        retryButton.addTarget(self, action: #selector(retry), for: .touchUpInside)
        retryButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true

        cancelBatchButton.configuration = .plain()
        cancelBatchButton.configuration?.title = localized("Cancel")
        cancelBatchButton.addTarget(self, action: #selector(cancelBatch), for: .touchUpInside)
        cancelBatchButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        cancelBatchButton.isHidden = true

        statusActivity.hidesWhenStopped = true
        statusStack.addArrangedSubview(statusTitle)
        statusStack.addArrangedSubview(statusDetail)
        statusStack.addArrangedSubview(statusActivity)
        statusStack.addArrangedSubview(retryButton)
        statusStack.addArrangedSubview(cancelBatchButton)
        view.addSubview(statusStack)
        NSLayoutConstraint.activate([
            statusStack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            statusStack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            statusStack.leadingAnchor.constraint(greaterThanOrEqualTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
            statusStack.trailingAnchor.constraint(lessThanOrEqualTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20)
        ])
    }

    private func configureSearch() {
        searchController.obscuresBackgroundDuringPresentation = false
        searchController.searchResultsUpdater = self
        searchController.searchBar.placeholder = localized("Search PDF")
        searchController.searchBar.autocapitalizationType = .none
        searchController.searchBar.autocorrectionType = .no
        searchController.searchBar.tintColor = PdfChefBrand.accentText
        searchController.searchBar.searchTextField.textColor = PdfChefBrand.ink
        navigationItem.searchController = searchController
        // Keep search discoverable without requiring a pull-down gesture. The
        // reader still gives the extreme-right navigation position to Tools.
        navigationItem.hidesSearchBarWhenScrolling = false
        definesPresentationContext = true
    }

    private func loadDocument() {
        loadGeneration += 1
        let generation = loadGeneration
        showLoading(title: localized("Opening PDF"), detail: localized("Large files may take a moment."))
        stopSearch()
        removePaged()
        pdfView.document = nil
        document = nil
        let documentURL = documentURL
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let loaded = PDFDocument(url: documentURL)
            // Read here, once, while no other thread has the document. A locked PDF has none yet.
            let bookmarks = loaded.map { PdfChefReaderBookmarks.read($0) } ?? []
            DispatchQueue.main.async { [weak self] in
                guard let self, !self.finished, generation == self.loadGeneration else { return }
                guard let loaded else {
                    self.showLoadError()
                    return
                }
                self.document = loaded
                if loaded.isLocked {
                    self.hideLoading()
                    self.requestPassword(for: loaded, message: nil)
                } else {
                    self.display(loaded, bookmarks: bookmarks)
                }
            }
        }
    }

    private func display(_ document: PDFDocument, bookmarks: [PdfChefReaderBookmark]) {
        hideLoading()
        self.bookmarks = bookmarks
        backPage = nil
        arrival = nil
        // Also for a PDF loaded again (Retry, or after preparing parts): it opens anew.
        firstPagePending = true
        document.delegate = self
        pdfView.document = document
        pdfView.autoScales = true
        updateZoomBounds()
        applyReadingView()
        settleFirstPage()
        UIAccessibility.post(notification: .screenChanged, argument: paged?.view ?? pdfView)
    }

    private func updateZoomBounds() {
        guard pdfView.document != nil else { return }
        let fitScale = pdfView.scaleFactorForSizeToFit
        if fitScale > 0 {
            pdfView.minScaleFactor = fitScale
            pdfView.maxScaleFactor = fitScale * 6
        }
    }

    private func requestPassword(for document: PDFDocument, message: String?) {
        let alert = UIAlertController(title: localized("Password required"), message: message, preferredStyle: .alert)
        alert.addTextField { field in
            field.placeholder = localized("PDF password")
            field.isSecureTextEntry = true
            field.textContentType = nil
            field.autocorrectionType = .no
            field.autocapitalizationType = .none
        }
        alert.addAction(UIAlertAction(title: localized("Close"), style: .cancel) { [weak self] _ in self?.finish(.closed) })
        alert.addAction(UIAlertAction(title: localized("Open"), style: .default) { [weak self, weak alert] _ in
            guard let self else { return }
            let exactPassword = alert?.textFields?.first?.text ?? ""
            alert?.textFields?.first?.text = nil
            self.unlock(document, withPassword: exactPassword)
        })
        present(alert, animated: !UIAccessibility.isReduceMotionEnabled)
    }

    private func unlock(_ document: PDFDocument, withPassword password: String) {
        loadGeneration += 1
        let generation = loadGeneration
        showLoading(title: localized("Opening PDF"), detail: nil)
        DispatchQueue.global(qos: .userInitiated).async { [weak self, weak document] in
            let didUnlock = document?.unlock(withPassword: password) ?? false
            let bookmarks = document.map { PdfChefReaderBookmarks.read($0) } ?? []
            DispatchQueue.main.async { [weak self, weak document] in
                guard let self, let document, !self.finished, generation == self.loadGeneration else { return }
                if didUnlock {
                    self.display(document, bookmarks: bookmarks)
                } else {
                    self.hideLoading()
                    self.requestPassword(for: document, message: localized("That password did not open this PDF."))
                }
            }
        }
    }

    private func showLoading(title: String, detail: String?) {
        setPagesHidden(true)
        statusTitle.text = title
        statusDetail.text = detail
        statusDetail.isHidden = detail == nil
        retryButton.isHidden = true
        cancelBatchButton.isHidden = true
        statusActivity.startAnimating()
        statusStack.isHidden = false
        previousPageButton.isEnabled = false
        nextPageButton.isEnabled = false
        pageLabel.text = "—"
        pagePill.isButton = false
    }

    private func hideLoading() {
        statusActivity.stopAnimating()
        statusStack.isHidden = true
        statusDetail.isHidden = false
        retryButton.isHidden = false
        cancelBatchButton.isHidden = true
        setPagesHidden(false)
    }

    private func showLoadError() {
        statusActivity.stopAnimating()
        setPagesHidden(true)
        statusTitle.text = localized("Couldn’t open PDF")
        statusDetail.text = localized("The file may be damaged or use an unsupported PDF feature.")
        statusStack.isHidden = false
        statusDetail.isHidden = false
        retryButton.isHidden = false
        cancelBatchButton.isHidden = true
        pageLabel.text = "—"
        pagePill.isButton = false
        previousPageButton.isEnabled = false
        nextPageButton.isEnabled = false
        UIAccessibility.post(notification: .screenChanged, argument: statusTitle)
    }

    func updateSearchResults(for searchController: UISearchController) {
        searchGeneration += 1
        let generation = searchGeneration
        searchWorkItem?.cancel()
        stopActiveSearch(document: document)
        let query = searchController.searchBar.text ?? ""
        guard !query.isEmpty, let document else {
            stopSearch()
            return
        }
        let work = DispatchWorkItem { [weak self, weak document] in
            guard let self, let document, generation == self.searchGeneration else { return }
            self.beginSearch(query, generation: generation, document: document)
        }
        searchWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: work)
    }

    func didMatchString(_ instance: PDFSelection) {
        searchStateLock.lock()
        defer { searchStateLock.unlock() }
        guard activeSearchGeneration != nil else { return }
        searchMatchCount += 1
        if searchMatches.count < Self.maximumHighlightedSearchMatches {
            searchMatches.append(instance)
        }
    }

    func documentDidEndDocumentFind(_ notification: Notification) {
        searchStateLock.lock()
        let generation = activeSearchGeneration
        let matches = searchMatches
        let matchCount = searchMatchCount
        activeSearchGeneration = nil
        searchStateLock.unlock()
        DispatchQueue.main.async { [weak self] in
            guard let self, !self.finished, generation == self.searchGeneration else { return }
            self.shownMatches = matches
            self.shownMatchCount = matchCount
            self.searchController.searchBar.accessibilityValue = matchCount == 0
                ? localized("No matches")
                : localized("%lld matches", matchCount)
            guard !matches.isEmpty else {
                self.pdfView.highlightedSelections = nil
                self.paged?.clearMatches()
                self.setToolbarItems(self.pageToolbarItems, animated: false)
                return
            }
            // Start at the first match on or after the page being read.
            var start = 0
            if let document = self.document, let current = self.pageBeingRead() {
                let currentIndex = current - 1
                start = matches.firstIndex { match in
                    guard let page = match.pages.first else { return false }
                    return document.index(for: page) >= currentIndex
                } ?? 0
            }
            self.showMatch(at: start)
        }
    }

    private func beginSearch(_ query: String, generation: Int, document: PDFDocument) {
        guard generation == searchGeneration, !finished else { return }
        if document.isFinding {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self, weak document] in
                guard let self, let document else { return }
                self.beginSearch(query, generation: generation, document: document)
            }
            return
        }
        searchStateLock.lock()
        searchMatches.removeAll(keepingCapacity: true)
        searchMatchCount = 0
        activeSearchGeneration = generation
        searchStateLock.unlock()
        document.delegate = self
        document.beginFindString(query, withOptions: [.caseInsensitive])
    }

    private func stopActiveSearch(document: PDFDocument?) {
        searchStateLock.lock()
        activeSearchGeneration = nil
        searchStateLock.unlock()
        document?.cancelFindString()
    }

    private func stopSearch(resetQueryValue: Bool = true) {
        searchWorkItem?.cancel()
        searchWorkItem = nil
        stopActiveSearch(document: document)
        searchStateLock.lock()
        searchMatches.removeAll(keepingCapacity: false)
        searchMatchCount = 0
        searchStateLock.unlock()
        pdfView.highlightedSelections = nil
        pdfView.currentSelection = nil
        paged?.clearMatches()
        shownMatches = []
        shownMatchCount = 0
        searchIndex = 0
        if !pageToolbarItems.isEmpty, toolbarItems?.first !== pageToolbarItems.first {
            setToolbarItems(pageToolbarItems, animated: false)
        }
        if resetQueryValue {
            searchController.searchBar.accessibilityValue = nil
        }
    }

    @objc private func pageChanged() {
        guard let document, let current = pageBeingRead() else {
            pageLabel.text = "—"
            pagePill.isButton = false
            return
        }
        let spoken = localized("Page %lld of %lld", current, document.pageCount)
        pageLabel.text = localized("%lld of %lld", current, document.pageCount)
        pageLabel.accessibilityLabel = spoken
        pagePill.isButton = canGoTo
        pagePill.accessibilityLabel = localized("%@. Go to a page", spoken)
        previousPageButton.isEnabled = canGoBack
        nextPageButton.isEnabled = canGoOn
        rememberPlace()
    }

    /// One page and no bookmarks: there is nowhere to go, so the page count stays a plain label.
    private var canGoTo: Bool {
        guard let document else { return false }
        return document.pageCount > 1 || !bookmarks.isEmpty
    }

    @objc private func showGoTo() {
        // An open search is itself presented over the reader, so the sheet opens from there.
        let presenter: UIViewController = presentedViewController === searchController ? searchController : self
        guard presenter.presentedViewController == nil, presenter.transitionCoordinator == nil,
              canGoTo, let document, let current = pageBeingRead() else { return }
        searchController.searchBar.searchTextField.resignFirstResponder()
        let sheet = PdfChefReaderGoToViewController(
            pageCount: document.pageCount,
            currentPage: current,
            backPage: backPage,
            bookmarks: bookmarks,
            pageByPage: Self.readsPageByPage,
            onChoice: { [weak self] choice in self?.go(to: choice) },
            onView: { [weak self] pageByPage in
                Self.readsPageByPage = pageByPage
                self?.applyReadingView()
            },
            onClosed: { [weak self] in
                guard let self else { return }
                UIAccessibility.post(notification: .screenChanged, argument: self.pagePill)
            }
        )
        // A presented screen does not take these from the reader: Light or Dark, and the
        // direction of the language, as chosen in the app.
        sheet.overrideUserInterfaceStyle = navigationController?.overrideUserInterfaceStyle ?? .unspecified
        let direction = PdfChefLocalization.layoutDirection
        if direction != .unspecified { sheet.traitOverrides.layoutDirection = direction }
        presenter.present(sheet, animated: !UIAccessibility.isReduceMotionEnabled)
    }

    /// A jump from the "Go to" sheet. The page it leaves is the one "Back to page" offers next.
    private func go(to choice: PdfChefReaderGoToChoice) {
        let left = pageBeingRead()
        switch choice {
        case .page(let page):
            if page != left { backPage = left }
            show(page: page)
        case .bookmark(let index):
            guard bookmarks.indices.contains(index) else { return }
            let bookmark = bookmarks[index]
            if bookmark.page != left { backPage = left }
            show(page: bookmark.page, point: bookmark.point)
        case .back(let page):
            backPage = nil
            show(page: page)
        }
        // At once, also when PDFKit does not report another page.
        pageChanged()
    }

    // Both pages may already be on the screen, and then the step moves on without scrolling.
    @objc private func previousPage() {
        if let paged {
            paged.step(-1)
            return
        }
        arrival = nil
        pdfView.goToPreviousPage(nil)
    }

    @objc private func nextPage() {
        if let paged {
            paged.step(1)
            return
        }
        arrival = nil
        pdfView.goToNextPage(nil)
    }

    @objc private func retry() { loadDocument() }
    /// Bar buttons stay tappable while a sheet slides in over them. Presenting or
    /// closing from that moment leaves the new sheet unable to dismiss, so wait it out.
    private var isIdleForBarAction: Bool {
        presentedViewController == nil && transitionCoordinator == nil
    }

    @objc private func share() {
        guard isIdleForBarAction else { return }
        shareDocument(self)
    }

    @objc private func close() {
        guard isIdleForBarAction else { return }
        finish(.closed)
    }

    @objc private func showTools() {
        guard isIdleForBarAction else { return }
        let sheet = UIAlertController(title: localized("PDF Tools"), message: nil, preferredStyle: .actionSheet)
        // The same as a tap on the page, for people who can't find or make that tap.
        if pdfView.document != nil, !pdfView.isHidden {
            sheet.addAction(UIAlertAction(title: localized("Full Screen"), style: .default) { [weak self] _ in
                self?.setFullScreen(true)
            })
        }
        if canVerifySignatures {
            sheet.addAction(UIAlertAction(title: localized("Verify PDF Signatures"), style: .default) { [weak self] _ in
                guard let self else { return }
                self.verifySignatures(self)
            })
        }
        for tool in Self.tools {
            sheet.addAction(UIAlertAction(title: localized(tool.title), style: .default) { [weak self] _ in
                guard let self else { return }
                if self.documentSizeBytes > Self.maximumToolHandoffBytes {
                    self.showLargeDocumentOptions()
                } else {
                    self.finish(.tool(tool.path))
                }
            })
        }
        sheet.addAction(UIAlertAction(title: localized("Cancel"), style: .cancel))
        sheet.popoverPresentationController?.barButtonItem = navigationItem.rightBarButtonItems?.first
        present(sheet, animated: !UIAccessibility.isReduceMotionEnabled)
    }

    private func showLargeDocumentOptions() {
        if document?.isEncrypted == true || document?.isLocked == true {
            let alert = UIAlertController(
                title: localized("Unlocked copy needed"),
                message: localized("Save an unlocked copy before preparing this large PDF for tools."),
                preferredStyle: .alert
            )
            alert.addAction(UIAlertAction(title: localized("OK"), style: .default))
            present(alert, animated: !UIAccessibility.isReduceMotionEnabled)
            return
        }

        let alert = UIAlertController(
            title: localized("Prepare for tools?"),
            message: localized("PDF Chef will create smaller PDF parts and keep the original unchanged. Each part is a separate file, so forms, signatures, metadata, and page numbering may not carry across parts."),
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: localized("Cancel"), style: .cancel))
        alert.addAction(UIAlertAction(title: localized("Create Smaller Parts"), style: .default) { [weak self] _ in
            self?.startLargeDocumentPreparation()
        })
        present(alert, animated: !UIAccessibility.isReduceMotionEnabled)
    }

    private func startLargeDocumentPreparation() {
        guard batchCancellation == nil else { return }
        stopSearch()
        document?.delegate = nil
        pdfView.document = nil
        document = nil
        let cancellation = PdfChefPdfBatchCancellationToken()
        batchCancellation = cancellation
        furthestPreparedPage = 0
        cancelBatchButton.isEnabled = true
        showBatchProgress(.init(stage: .preparing, completed: 0, total: 0))
        setReaderChromeEnabled(false)
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Prepare large PDF") { [weak self] in
            guard let self else { return }
            self.batchCancellation?.cancel()
            self.endBackgroundTask()
        }
        prepareLargeDocument(
            cancellation,
            { [weak self] progress in
                DispatchQueue.main.async { self?.showBatchProgress(progress) }
            },
            { [weak self] result in
                DispatchQueue.main.async { self?.finishLargeDocumentPreparation(result) }
            }
        )
    }

    private func showBatchProgress(_ progress: PdfChefPdfBatchProgress) {
        guard !finished, batchCancellation != nil else { return }
        pdfView.isHidden = true
        retryButton.isHidden = true
        cancelBatchButton.isHidden = false
        statusActivity.startAnimating()
        statusStack.isHidden = false
        statusDetail.isHidden = false
        switch progress.stage {
        case .preparing:
            furthestPreparedPage = max(furthestPreparedPage, progress.completed)
            statusTitle.text = localized("Creating smaller PDFs")
            statusDetail.text = progress.total > 0
                ? localized("Preparing page %lld of %lld", min(furthestPreparedPage, progress.total), progress.total)
                : localized("Preparing pages…")
        case .saving:
            statusTitle.text = localized("Saving smaller PDFs")
            statusDetail.text = localized("Saved %lld of %lld", progress.completed, progress.total)
        }
    }

    private func finishLargeDocumentPreparation(_ result: Result<Int, Error>) {
        guard batchCancellation != nil, !finished else { return }
        batchCancellation = nil
        endBackgroundTask()
        statusActivity.stopAnimating()
        cancelBatchButton.isHidden = true
        setReaderChromeEnabled(true)

        switch result {
        case .success(let partCount):
            let alert = UIAlertController(
                title: localized("Parts ready"),
                message: localized("Created %lld smaller PDFs. Find them in Recent and open any part with Tools.", partCount),
                preferredStyle: .alert
            )
            alert.addAction(UIAlertAction(title: localized("Done"), style: .default) { [weak self] _ in
                self?.finish(.batched(partCount))
            })
            present(alert, animated: !UIAccessibility.isReduceMotionEnabled)
        case .failure(let error):
            if let batchError = error as? PdfChefPdfBatcherError,
               case .cancelled = batchError {
                loadDocument()
                return
            }
            let alert = UIAlertController(
                title: localized("Couldn’t create smaller PDFs"),
                message: error.localizedDescription,
                preferredStyle: .alert
            )
            alert.addAction(UIAlertAction(title: localized("OK"), style: .default) { [weak self] _ in
                self?.loadDocument()
            })
            present(alert, animated: !UIAccessibility.isReduceMotionEnabled)
        }
    }

    private func setReaderChromeEnabled(_ enabled: Bool) {
        navigationItem.leftBarButtonItem?.isEnabled = enabled
        navigationItem.rightBarButtonItems?.forEach { $0.isEnabled = enabled }
        previousPageButton.isEnabled = enabled && canGoBack
        nextPageButton.isEnabled = enabled && canGoOn
        pagePill.isButton = enabled && canGoTo
        searchController.searchBar.isUserInteractionEnabled = enabled
    }

    @objc private func cancelBatch() {
        batchCancellation?.cancel()
        cancelBatchButton.isEnabled = false
        statusDetail.text = localized("Cancelling…")
    }

    private func endBackgroundTask() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    override func didReceiveMemoryWarning() {
        super.didReceiveMemoryWarning()
        stopSearch()
        paged?.dropSparePictures()
    }

    private func finish(_ result: PdfChefReaderResult) {
        guard !finished else { return }
        rememberPlace()
        finished = true
        batchCancellation?.cancel()
        batchCancellation = nil
        endBackgroundTask()
        loadGeneration += 1
        stopSearch()
        document?.delegate = nil
        pdfView.document = nil
        document = nil
        dismiss(animated: !UIAccessibility.isReduceMotionEnabled) { [onFinished] in
            onFinished(result)
        }
    }
}
