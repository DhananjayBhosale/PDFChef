import PDFKit
import UIKit

/// Places on a PDF page as the page is shown: turned by its rotation, from the top left, in points.
struct PdfChefPageSpace {
    let size: CGSize
    private let toShown: CGAffineTransform

    init(box: CGRect, rotation: Int) {
        switch ((rotation % 360) + 360) % 360 {
        case 90:
            size = CGSize(width: box.height, height: box.width)
            toShown = CGAffineTransform(a: 0, b: 1, c: 1, d: 0, tx: -box.minY, ty: -box.minX)
        case 180:
            size = box.size
            toShown = CGAffineTransform(a: -1, b: 0, c: 0, d: 1, tx: box.maxX, ty: -box.minY)
        case 270:
            size = CGSize(width: box.height, height: box.width)
            toShown = CGAffineTransform(a: 0, b: -1, c: -1, d: 0, tx: box.maxY, ty: box.maxX)
        default:
            size = box.size
            toShown = CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: -box.minX, ty: box.maxY)
        }
    }

    init(_ page: PDFPage) {
        self.init(box: page.bounds(for: .cropBox), rotation: page.rotation)
    }

    /// A place on the page, on a page shown `width` wide.
    func shown(_ rect: CGRect, width: CGFloat) -> CGRect {
        rect.applying(toShown).applying(scale(to: width))
    }

    func onPage(_ point: CGPoint, width: CGFloat) -> CGPoint {
        point.applying(toShown.concatenating(scale(to: width)).inverted())
    }

    /// The size of the page seen whole in a room.
    func fitted(in room: CGSize) -> CGSize {
        guard size.width > 0, size.height > 0, room.width > 0, room.height > 0 else { return .zero }
        let scale = min(room.width / size.width, room.height / size.height)
        return CGSize(width: (size.width * scale).rounded(.down), height: (size.height * scale).rounded(.down))
    }

    private func scale(to width: CGFloat) -> CGAffineTransform {
        let scale = width / max(size.width, 1)
        return CGAffineTransform(scaleX: scale, y: scale)
    }
}

/// Pictures of whole pages, drawn away from the main thread. Only the page in view and its
/// neighbours are kept.
final class PdfChefPagePictures {
    private let document: PDFDocument
    private let queue = DispatchQueue(label: "com.dhananjaytech.pdfchef.reader-pages", qos: .userInitiated)
    private let lock = NSLock()
    private var wanted: Set<Int> = []
    // Main thread only.
    private var pictures: [Int: UIImage] = [:]
    private var waiting: [Int: [(UIImage) -> Void]] = [:]

    init(document: PDFDocument) {
        self.document = document
    }

    /// The part `region` of a page that is shown `size` large.
    static func draw(_ page: PDFPage, size: CGSize, region: CGRect, scale: CGFloat) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = true
        format.preferredRange = .standard
        return UIGraphicsImageRenderer(size: region.size, format: format).image { renderer in
            let context = renderer.cgContext
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: region.size))
            let shown = PdfChefPageSpace(page).size
            context.translateBy(x: -region.minX, y: -region.minY)
            context.scaleBy(x: size.width / max(shown.width, 1), y: size.height / max(shown.height, 1))
            context.translateBy(x: 0, y: shown.height)
            context.scaleBy(x: 1, y: -1)
            page.draw(with: .cropBox, to: context)
        }
    }

    /// The pages worth a picture now. Others are let go, and not drawn any more.
    func keep(_ indexes: Set<Int>) {
        lock.withLock { wanted = indexes }
        pictures = pictures.filter { indexes.contains($0.key) }
        waiting = waiting.filter { indexes.contains($0.key) }
    }

    func clear() {
        pictures.removeAll()
    }

    /// Gives a page's picture, at once when it is there already.
    func picture(of index: Int, size: CGSize, scale: CGFloat, then: @escaping (UIImage) -> Void) {
        if let ready = pictures[index], abs(ready.size.width - size.width) < 1 {
            then(ready)
            return
        }
        guard size.width >= 1, size.height >= 1 else { return }
        waiting[index, default: []].append(then)
        guard waiting[index]?.count == 1 else { return }
        queue.async { [weak self] in
            guard let self else { return }
            let picture = self.lock.withLock({ self.wanted.contains(index) }) ? self.document.page(at: index).map {
                Self.draw($0, size: size, region: CGRect(origin: .zero, size: size), scale: scale)
            } : nil
            DispatchQueue.main.async {
                let asked = self.waiting.removeValue(forKey: index) ?? []
                guard let picture else { return }
                if self.lock.withLock({ self.wanted.contains(index) }) { self.pictures[index] = picture }
                asked.forEach { $0(picture) }
            }
        }
    }

    /// A sharper picture of the part in view, after the pages that wait.
    func detail(of index: Int, size: CGSize, region: CGRect, scale: CGFloat, then: @escaping (UIImage?) -> Void) {
        queue.async { [weak self] in
            let picture = self?.document.page(at: index).map { Self.draw($0, size: size, region: region, scale: scale) }
            DispatchQueue.main.async { then(picture) }
        }
    }
}

/// The page as VoiceOver reads it. Its text is asked for only then: it can be long.
private final class PdfChefPagedSheetView: UIView {
    var text: () -> String? = { nil }

    override var accessibilityValue: String? {
        get { text() }
        set { _ = newValue }
    }
}

/// One page, whole on the reader's paper. Two fingers or a double tap zoom it.
private final class PdfChefPagedPageViewController: UIViewController, UIScrollViewDelegate {
    struct Mark {
        let rect: CGRect
        let color: UIColor
    }

    private static let margin: CGFloat = 10
    private static let maximumZoom: CGFloat = 6

    let index: Int
    private let page: PDFPage
    private let space: PdfChefPageSpace
    private let pictures: PdfChefPagePictures
    private let onZoom: () -> Void
    private let onScroll: (Int) -> Bool
    private let scrollView = UIScrollView()
    private let sheet = PdfChefPagedSheetView()
    private let picture = UIImageView()
    private let detail = UIImageView()
    private let markLayer = UIView()
    private var detailRun = 0
    var marks: [Mark] = [] { didSet { drawMarks() } }

    init(
        index: Int,
        page: PDFPage,
        label: String,
        pictures: PdfChefPagePictures,
        onZoom: @escaping () -> Void,
        onScroll: @escaping (Int) -> Bool
    ) {
        self.index = index
        self.page = page
        self.space = PdfChefPageSpace(page)
        self.pictures = pictures
        self.onZoom = onZoom
        self.onScroll = onScroll
        super.init(nibName: nil, bundle: nil)
        sheet.isAccessibilityElement = true
        sheet.accessibilityLabel = label
        sheet.accessibilityTraits = .staticText
        sheet.text = { [weak page] in page?.string }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    var isZoomed: Bool { scrollView.zoomScale > 1.01 }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = PdfChefBrand.sunken
        scrollView.delegate = self
        scrollView.maximumZoomScale = Self.maximumZoom
        scrollView.contentInsetAdjustmentBehavior = .never
        scrollView.showsHorizontalScrollIndicator = false
        scrollView.showsVerticalScrollIndicator = false
        scrollView.decelerationRate = .fast
        // A page seen whole has nothing to scroll: the finger turns it instead.
        scrollView.isScrollEnabled = false
        scrollView.frame = view.bounds
        scrollView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(scrollView)
        sheet.backgroundColor = .white
        sheet.layer.shadowColor = UIColor.black.cgColor
        sheet.layer.shadowOpacity = 0.16
        sheet.layer.shadowRadius = 10
        sheet.layer.shadowOffset = CGSize(width: 0, height: 4)
        scrollView.addSubview(sheet)
        for part in [picture, detail, markLayer] {
            part.isUserInteractionEnabled = false
            sheet.addSubview(part)
        }
        detail.isHidden = true
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let room = view.bounds.insetBy(dx: Self.margin, dy: Self.margin).size
        let size = space.fitted(in: room)
        guard size.width >= 1, size != sheet.bounds.size else { return centre() }
        scrollView.zoomScale = 1
        sheet.transform = .identity
        sheet.frame = CGRect(origin: .zero, size: size)
        scrollView.contentSize = size
        sheet.layer.shadowPath = UIBezierPath(rect: sheet.bounds).cgPath
        picture.frame = sheet.bounds
        markLayer.frame = sheet.bounds
        dropDetail()
        centre()
        drawMarks()
        pictures.picture(of: index, size: size, scale: traitCollection.displayScale) { [weak self] image in
            self?.picture.image = image
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // A page starts whole again when it is turned back to.
        scrollView.zoomScale = 1
        dropDetail()
    }

    override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
        let rtl = view.effectiveUserInterfaceLayoutDirection == .rightToLeft
        switch direction {
        case .next: return onScroll(1)
        case .previous: return onScroll(-1)
        case .left: return onScroll(rtl ? -1 : 1)
        case .right: return onScroll(rtl ? 1 : -1)
        default: return false
        }
    }

    /// The link or form field under a finger.
    func annotation(at point: CGPoint, in other: UIView) -> PDFAnnotation? {
        let here = sheet.convert(point, from: other)
        guard sheet.bounds.contains(here) else { return nil }
        return page.annotation(at: space.onPage(here, width: sheet.bounds.width))
    }

    func toggleZoom(at point: CGPoint, in other: UIView) {
        let animated = !UIAccessibility.isReduceMotionEnabled
        if isZoomed {
            scrollView.setZoomScale(1, animated: animated)
            return
        }
        let here = sheet.convert(point, from: other)
        let size = CGSize(width: scrollView.bounds.width / 2.5, height: scrollView.bounds.height / 2.5)
        scrollView.zoom(
            to: CGRect(x: here.x - size.width / 2, y: here.y - size.height / 2, width: size.width, height: size.height),
            animated: animated
        )
    }

    /// Brings a place on a zoomed page into view.
    func reveal(_ rect: CGRect) {
        guard isZoomed else { return }
        let shown = sheet.convert(space.shown(rect, width: sheet.bounds.width).insetBy(dx: -20, dy: -40), to: scrollView)
        scrollView.scrollRectToVisible(shown, animated: !UIAccessibility.isReduceMotionEnabled)
    }

    private func drawMarks() {
        guard isViewLoaded, sheet.bounds.width >= 1 else { return }
        markLayer.subviews.forEach { $0.removeFromSuperview() }
        for mark in marks {
            let box = UIView(frame: space.shown(mark.rect, width: sheet.bounds.width))
            box.backgroundColor = mark.color
            markLayer.addSubview(box)
        }
    }

    // MARK: Zoom

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { sheet }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        scrollView.isScrollEnabled = isZoomed
        centre()
        onZoom()
        if !isZoomed { dropDetail() }
    }

    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) { sharpen() }
    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { sharpen() }
    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) { sharpen() }
    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { sharpen() }
    }

    private func centre() {
        let free = CGSize(
            width: scrollView.bounds.width - sheet.frame.width,
            height: scrollView.bounds.height - sheet.frame.height
        )
        scrollView.contentInset = UIEdgeInsets(
            top: max(0, free.height / 2), left: max(0, free.width / 2),
            bottom: max(0, free.height / 2), right: max(0, free.width / 2)
        )
    }

    private func dropDetail() {
        detailRun += 1
        detail.isHidden = true
        detail.image = nil
    }

    /// Draws the part in view again at the screen's own resolution, once the page rests.
    private func sharpen() {
        guard isZoomed else { return dropDetail() }
        detailRun += 1
        let run = detailRun
        let part = scrollView.convert(scrollView.bounds, to: sheet).intersection(sheet.bounds)
        guard !part.isNull, part.width >= 1, part.height >= 1 else { return }
        let scale = traitCollection.displayScale * scrollView.zoomScale
        pictures.detail(of: index, size: sheet.bounds.size, region: part, scale: scale) { [weak self] image in
            guard let self, run == self.detailRun, let image else { return }
            self.detail.image = image
            self.detail.frame = part
            self.detail.isHidden = false
        }
    }
}

/// "Page by page": one whole page at a time that turns like a sheet of paper, under a finger, with a
/// tap at the side or from the page bar. Mirrors components/UI/TurningPage.tsx.
final class PdfChefReaderPagedViewController: UIViewController, UIPageViewControllerDataSource,
    UIPageViewControllerDelegate, UIGestureRecognizerDelegate {
    /// The share of the width, on each side, where a tap turns the page.
    static let edge: CGFloat = 0.25

    private let document: PDFDocument
    private let pictures: PdfChefPagePictures
    private let rightToLeft: Bool
    private let pages: UIPageViewController
    private let edgeTap = UITapGestureRecognizer()
    private let middleTap = UITapGestureRecognizer()
    private let doubleTap = UITapGestureRecognizer()
    private let swipes = [UISwipeGestureRecognizer(), UISwipeGestureRecognizer()]

    /// The page being read, or turned to, from 0.
    private(set) var page: Int
    /// The page moved on.
    var onPage: () -> Void = {}
    /// A tap in the middle of the page.
    var onTap: () -> Void = {}
    /// A link in the document leads to another page (from 1).
    var onLink: (Int) -> Void = { _ in }

    private var turning = false
    /// The page asked for when a finger took hold of the sheet.
    private var pageAtPull: Int?
    private var matches: [Int: [(match: PDFSelection, color: UIColor)]] = [:]

    init(document: PDFDocument, page: Int, rightToLeft: Bool) {
        self.document = document
        self.page = min(max(0, page), max(0, document.pageCount - 1))
        self.rightToLeft = rightToLeft
        self.pictures = PdfChefPagePictures(document: document)
        // The sheets hang on the side where the language starts to read.
        let spine: UIPageViewController.SpineLocation = rightToLeft ? .max : .min
        self.pages = UIPageViewController(
            transitionStyle: .pageCurl,
            navigationOrientation: .horizontal,
            options: [.spineLocation: spine.rawValue]
        )
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = PdfChefBrand.sunken
        view.clipsToBounds = true
        addChild(pages)
        pages.view.frame = view.bounds
        pages.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(pages.view)
        pages.didMove(toParent: self)
        pages.dataSource = self
        pages.delegate = self

        // Its own tap would also take one on a link, or in the middle.
        pages.gestureRecognizers.compactMap { $0 as? UITapGestureRecognizer }.forEach { $0.isEnabled = false }
        pages.gestureRecognizers.compactMap { $0 as? UIPanGestureRecognizer }.forEach { $0.delegate = self }
        doubleTap.numberOfTapsRequired = 2
        middleTap.require(toFail: doubleTap)
        for (tap, action) in [
            (edgeTap, #selector(edgeTapped)), (middleTap, #selector(middleTapped)), (doubleTap, #selector(doubleTapped))
        ] {
            tap.addTarget(self, action: action)
            tap.delegate = self
            view.addGestureRecognizer(tap)
        }
        for (swipe, direction) in zip(swipes, [UISwipeGestureRecognizer.Direction.left, .right]) {
            swipe.direction = direction
            swipe.addTarget(self, action: #selector(swiped))
            view.addGestureRecognizer(swipe)
        }
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(applyGestures),
            name: UIAccessibility.reduceMotionStatusDidChangeNotification,
            object: nil
        )
        settle()
        if let first = screen(for: page) { pages.setViewControllers([first], direction: .forward, animated: false) }
        applyGestures()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        prepareNeighbours()
    }

    // MARK: Turning

    /// Turns to a page. A page asked for while a sheet is still in the air is turned to next.
    func turn(to index: Int, animated: Bool = true) {
        guard index >= 0, index < document.pageCount, index != page else { return }
        page = index
        onPage()
        if !turning { bring(animated: animated) }
    }

    @discardableResult
    func step(_ step: Int) -> Bool {
        let next = page + step
        guard next >= 0, next < document.pageCount else { return false }
        turn(to: next)
        return true
    }

    private var shown: PdfChefPagedPageViewController? { pages.viewControllers?.first as? PdfChefPagedPageViewController }

    private func bring(animated: Bool) {
        settle()
        guard let shown, shown.index != page, let next = screen(for: page) else { return }
        let turns = animated && !UIAccessibility.isReduceMotionEnabled && viewIfLoaded?.window != nil
        turning = true
        applyGestures()
        let forward = (page > shown.index) != rightToLeft
        pages.setViewControllers([next], direction: forward ? .forward : .reverse, animated: turns) { [weak self] _ in
            // UIKit may still be tidying up when it calls this.
            DispatchQueue.main.async { self?.landed() }
        }
    }

    private func landed() {
        turning = false
        applyGestures()
        if let shown, shown.index != page {
            bring(animated: true)
        } else {
            announce()
        }
    }

    private func announce() {
        prepareNeighbours()
        guard UIAccessibility.isVoiceOverRunning else { return }
        UIAccessibility.post(notification: .pageScrolled, argument: label(for: page))
    }

    private func label(for index: Int) -> String {
        localized("Page %lld of %lld", index + 1, document.pageCount)
    }

    private func settle() {
        pictures.keep([page - 1, page, page + 1])
    }

    /// The pages next to the one in view are drawn while nothing moves, so a finger finds them ready.
    private func prepareNeighbours() {
        settle()
        let room = view.bounds.insetBy(dx: 10, dy: 10).size
        for index in [page + 1, page - 1] where index >= 0 && index < document.pageCount {
            guard let neighbour = document.page(at: index) else { continue }
            pictures.picture(
                of: index,
                size: PdfChefPageSpace(neighbour).fitted(in: room),
                scale: traitCollection.displayScale
            ) { _ in }
        }
    }

    private func screen(for index: Int) -> PdfChefPagedPageViewController? {
        guard index >= 0, index < document.pageCount, let page = document.page(at: index) else { return nil }
        let screen = PdfChefPagedPageViewController(
            index: index,
            page: page,
            label: label(for: index),
            pictures: pictures,
            onZoom: { [weak self] in self?.applyGestures() },
            onScroll: { [weak self] in self?.step($0) ?? false }
        )
        screen.marks = marks(on: index)
        return screen
    }

    // UIKit counts as "before" what a pull to the right brings. On sheets that hang on the right, that is the next page.
    func pageViewController(_ pages: UIPageViewController, viewControllerBefore screen: UIViewController) -> UIViewController? {
        (screen as? PdfChefPagedPageViewController).flatMap { self.screen(for: $0.index + (rightToLeft ? 1 : -1)) }
    }

    func pageViewController(_ pages: UIPageViewController, viewControllerAfter screen: UIViewController) -> UIViewController? {
        (screen as? PdfChefPagedPageViewController).flatMap { self.screen(for: $0.index + (rightToLeft ? -1 : 1)) }
    }

    func pageViewController(_ pages: UIPageViewController, willTransitionTo pending: [UIViewController]) {
        turning = true
        pageAtPull = page
    }

    func pageViewController(
        _ pages: UIPageViewController,
        didFinishAnimating finished: Bool,
        previousViewControllers: [UIViewController],
        transitionCompleted completed: Bool
    ) {
        // Another page may have been asked for while the sheet was in the air: then that one counts.
        if completed, let shown, page == pageAtPull, shown.index != page {
            page = shown.index
            onPage()
        }
        pageAtPull = nil
        landed()
    }

    // MARK: Touches

    /// A zoomed page is moved by the finger, not turned; with Reduce Motion a swipe changes the page without a sheet.
    @objc private func applyGestures() {
        let whole = !(shown?.isZoomed ?? false)
        let calm = UIAccessibility.isReduceMotionEnabled
        for pan in pages.gestureRecognizers where pan is UIPanGestureRecognizer {
            pan.isEnabled = whole && !calm && !(turning && pan.state == .possible)
        }
        swipes.forEach { $0.isEnabled = whole && calm }
    }

    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        if recognizer is UIPanGestureRecognizer { return true }
        let atEdge = side(of: touch.location(in: view)) != nil
        return recognizer === edgeTap ? atEdge : !atEdge
    }

    /// UIKit itself lets a sheet be taken only by an almost level pull, and a thumb moves in an arc. As on
    /// Android and the web, any pull that goes more across than down turns the page, if there is one that way.
    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        guard let pan = recognizer as? UIPanGestureRecognizer else { return true }
        let speed = pan.velocity(in: view)
        guard pan.numberOfTouches == 1, abs(speed.x) > abs(speed.y) * 1.2 else { return false }
        let next = (shown?.index ?? page) + ((speed.x < 0) != rightToLeft ? 1 : -1)
        return next >= 0 && next < document.pageCount && document.page(at: next) != nil
    }

    /// The page a tap at a side asks for: the one before (-1) or the next (1).
    private func side(of point: CGPoint) -> Int? {
        guard view.bounds.width > 0, !(shown?.isZoomed ?? false) else { return nil }
        let share = point.x / view.bounds.width
        guard share < Self.edge || share > 1 - Self.edge else { return nil }
        return (share > 0.5) != rightToLeft ? 1 : -1
    }

    @objc private func edgeTapped(_ tap: UITapGestureRecognizer) {
        let point = tap.location(in: view)
        guard !follow(at: point), let way = side(of: point) else { return }
        if !step(way) { onTap() }
    }

    @objc private func middleTapped(_ tap: UITapGestureRecognizer) {
        if !follow(at: tap.location(in: view)) { onTap() }
    }

    @objc private func doubleTapped(_ tap: UITapGestureRecognizer) {
        guard !turning else { return }
        shown?.toggleZoom(at: tap.location(in: view), in: view)
    }

    @objc private func swiped(_ swipe: UISwipeGestureRecognizer) {
        step((swipe.direction == .left) != rightToLeft ? 1 : -1)
    }

    /// Follows the link under a tap, as the scrolling reader does.
    private func follow(at point: CGPoint) -> Bool {
        guard let annotation = shown?.annotation(at: point, in: view) else { return false }
        let action = annotation.action
        if let url = annotation.url ?? (action as? PDFActionURL)?.url {
            if ["http", "https", "mailto", "tel"].contains(url.scheme?.lowercased() ?? "") { UIApplication.shared.open(url) }
            return true
        }
        if let target = (annotation.destination ?? (action as? PDFActionGoTo)?.destination)?.page {
            let index = document.index(for: target)
            if index != NSNotFound { onLink(index + 1) }
            return true
        }
        switch (action as? PDFActionNamed)?.name {
        case .nextPage: step(1)
        case .previousPage: step(-1)
        case .firstPage: onLink(1)
        case .lastPage: onLink(document.pageCount)
        default: return false
        }
        return true
    }

    // MARK: Search

    /// Colours the matches of a search and turns to the page of the current one.
    func show(matches found: [PDFSelection], current: Int, color: UIColor, currentColor: UIColor) {
        matches = [:]
        for (index, match) in found.enumerated() {
            for page in match.pages {
                matches[document.index(for: page), default: []].append((match, index == current ? currentColor : color))
            }
        }
        guard found.indices.contains(current), let target = found[current].pages.first else { return markShown() }
        turn(to: document.index(for: target))
        markShown()
        shown?.reveal(found[current].bounds(for: target))
    }

    func clearMatches() {
        guard !matches.isEmpty else { return }
        matches = [:]
        markShown()
    }

    private func markShown() {
        if let shown { shown.marks = marks(on: shown.index) }
    }

    private func marks(on index: Int) -> [PdfChefPagedPageViewController.Mark] {
        guard let found = matches[index], let page = document.page(at: index) else { return [] }
        return found.flatMap { entry in
            entry.match.selectionsByLine().filter { $0.pages.contains(page) }.map {
                PdfChefPagedPageViewController.Mark(rect: $0.bounds(for: page), color: entry.color)
            }
        }
    }

    func dropSparePictures() {
        pictures.keep([page])
        pictures.clear()
    }
}
