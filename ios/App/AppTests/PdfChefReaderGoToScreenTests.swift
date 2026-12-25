import PDFKit
import UIKit
import XCTest
@testable import App

/// Runs "Go to" in the real reader, presented over the app on a real screen. Every step goes
/// through what UIKit shows (the toolbar, the sheet's own controls), not through private state.
/// Pictures go to GOTO_SHOTS_DIR, or to goto-shots in the temporary directory.
final class PdfChefReaderGoToScreenTests: XCTestCase {
    private struct ScreenError: Error, CustomStringConvertible {
        let description: String
    }

    private struct Row {
        let title: String
        let page: Int
    }

    private static let pageCount = 24
    private static let rows = [
        Row(title: "Introduction", page: 1),
        Row(title: "Timeline", page: 4),
        Row(title: "Milestones", page: 6),
        Row(title: "Budget", page: 12),
        Row(title: "Appendix", page: 20),
        Row(title: "الملخص", page: 22)
    ]

    private var folder: URL!
    private var presentation: PdfChefDocumentPresentation?
    private weak var presenter: UIViewController?
    private weak var navigation: UINavigationController?
    private var results: [PdfChefReaderResult] = []

    override func setUpWithError() throws {
        folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("PdfChefReaderGoToScreenTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        UserDefaults.standard.removeObject(forKey: PdfChefReaderViewController.pageByPageKey)
    }

    override func tearDownWithError() throws {
        MainActor.assumeIsolated { dismissReader() }
        UserDefaults.standard.removeObject(forKey: PdfChefReaderViewController.pageByPageKey)
        if folder != nil { try? FileManager.default.removeItem(at: folder) }
        folder = nil
    }

    // MARK: Tests

    @MainActor
    func testTypingAPageJumpsThereAndBack() throws {
        let reader = try openReader(try makeLongPDF(), contentHash: UUID().uuidString, pageCount: Self.pageCount, page: 1)
        let pill = try pagePill(of: reader)
        XCTAssertTrue(pill.isEnabled)
        XCTAssertTrue(pill.isUserInteractionEnabled)
        XCTAssertTrue(pill.isAccessibilityElement)
        XCTAssertTrue(pill.accessibilityTraits.contains(.button))
        XCTAssertEqual(
            pill.accessibilityLabel,
            localized("%@. Go to a page", localized("Page %lld of %lld", 1, Self.pageCount))
        )

        // A page the file does not have keeps the sheet open and says which pages there are.
        let sheet = try openSheet(from: reader)
        XCTAssertEqual(buttonTitles(in: sheet), [localized("Go")], "Nothing to go back to before the first jump")
        let field = try XCTUnwrap(views(UITextField.self, in: sheet.view).first, "The sheet has no page field")
        let rangeText = localized("Enter a page from 1 to %lld.", Self.pageCount)
        let errorLabel = try XCTUnwrap(
            views(UILabel.self, in: sheet.view).first(where: { $0.text == rangeText }),
            "The sheet has no error label"
        )
        XCTAssertTrue(errorLabel.isHidden)
        saveScreenshot("01-sheet-open")

        enter("99", into: field)
        try tapButton(localized("Go"), in: sheet)
        spin(0.5)
        XCTAssertFalse(errorLabel.isHidden)
        XCTAssertTrue(reader.presentedViewController === sheet)
        XCTAssertFalse(sheet.isBeingDismissed)
        saveScreenshot("02-error")

        enter("12", into: field)
        XCTAssertTrue(errorLabel.isHidden, "Typing again removes the error")
        try tapButton(localized("Go"), in: sheet)
        try waitUntilClosed(sheet, reader: reader)
        try waitForPage(12, of: Self.pageCount, in: reader)
        saveScreenshot("03-after-jump-page-12")

        // The page the jump left is offered once.
        let backTitle = localized("Back to page %lld", 1)
        let second = try openSheet(from: reader)
        XCTAssertEqual(buttonTitles(in: second), [localized("Go"), backTitle])
        saveScreenshot("04-sheet-back-to-page")
        try tapButton(backTitle, in: second)
        try waitUntilClosed(second, reader: reader)
        try waitForPage(1, of: Self.pageCount, in: reader)

        let third = try openSheet(from: reader)
        XCTAssertEqual(buttonTitles(in: third), [localized("Go")])
    }

    @MainActor
    func testABookmarkJumpsToItsPageAndIsThenTheCurrentOne() throws {
        let reader = try openReader(try makeLongPDF(), contentHash: UUID().uuidString, pageCount: Self.pageCount, page: 1)
        let sheet = try openSheet(from: reader)
        saveScreenshot("05-sheet-bookmarks")
        let table = try XCTUnwrap(views(UITableView.self, in: sheet.view).first, "The sheet has no bookmarks")
        XCTAssertEqual(table.numberOfRows(inSection: 0), Self.rows.count)
        for (index, row) in Self.rows.enumerated() {
            let cell = try visibleCell(at: index, in: table)
            XCTAssertEqual(cell.accessibilityLabel, localized("%@, page %lld", row.title, row.page))
            XCTAssertEqual(cell.accessibilityTraits.contains(.selected), index == 0, row.title)
        }

        let budget = try XCTUnwrap(Self.rows.firstIndex(where: { $0.title == "Budget" }))
        let delegate = try XCTUnwrap(table.delegate)
        delegate.tableView?(table, didSelectRowAt: IndexPath(row: budget, section: 0))
        try waitUntilClosed(sheet, reader: reader)
        try waitForPage(12, of: Self.pageCount, in: reader)

        let second = try openSheet(from: reader)
        saveScreenshot("06-sheet-budget-current")
        let secondTable = try XCTUnwrap(views(UITableView.self, in: second.view).first)
        for (index, row) in Self.rows.enumerated() {
            let cell = try visibleCell(at: index, in: secondTable)
            XCTAssertEqual(cell.accessibilityTraits.contains(.selected), index == budget, row.title)
        }
    }

    @MainActor
    func testAPDFOpensAgainOnThePageItWasLeftOn() throws {
        let url = try makeLongPDF()
        let contentHash = UUID().uuidString
        let first = try openReader(url, contentHash: contentHash, pageCount: Self.pageCount, page: 1)
        let sheet = try openSheet(from: first)
        let field = try XCTUnwrap(views(UITextField.self, in: sheet.view).first)
        enter("14", into: field)
        try tapButton(localized("Go"), in: sheet)
        try waitUntilClosed(sheet, reader: first)
        try waitForPage(14, of: Self.pageCount, in: first)
        try closeWithTheCloseButton(first)

        let second = try openReader(url, contentHash: contentHash, pageCount: Self.pageCount, page: 14)
        XCTAssertFalse(second === first)
        saveScreenshot("07-reopened-page-14")
    }

    @MainActor
    func testOnePageWithoutBookmarksHasNowhereToGo() throws {
        let url = folder.appendingPathComponent("one-page.pdf")
        try makePDFData(pages: 1).write(to: url)
        let reader = try openReader(url, contentHash: UUID().uuidString, pageCount: 1, page: 1)
        let pill = try pagePill(of: reader)
        XCTAssertFalse(pill.isUserInteractionEnabled)
        XCTAssertFalse(pill.isAccessibilityElement)
        XCTAssertFalse(pill.accessibilityTraits.contains(.button))
        saveScreenshot("08-one-page")

        pill.sendActions(for: .touchUpInside)
        spin(0.5)
        XCTAssertNil(reader.presentedViewController)
    }

    // MARK: Page by page

    @MainActor
    func testPageByPageTurnsWholePagesAndKeepsThePlace() throws {
        let url = try makeLongPDF()
        let contentHash = UUID().uuidString
        let reader = try openReader(url, contentHash: contentHash, pageCount: Self.pageCount, page: 1)
        XCTAssertNil(paged(in: reader), "A PDF opens as one long scroll")

        var sheet = try openSheet(from: reader)
        enter("3", into: try XCTUnwrap(views(UITextField.self, in: sheet.view).first))
        try tapButton(localized("Go"), in: sheet)
        try waitUntilClosed(sheet, reader: reader)
        try waitForPage(3, of: Self.pageCount, in: reader)

        sheet = try openSheet(from: reader)
        saveScreenshot("10-sheet-view")
        try chooseView(1, in: sheet)
        try waitUntilClosed(sheet, reader: reader)
        try waitForPage(3, of: Self.pageCount, in: reader)
        XCTAssertNotNil(paged(in: reader))
        saveScreenshot("11-page-by-page")

        try tapToolbarButton(localized("Next page"), in: reader)
        spin(0.35)
        saveScreenshot("12-turning", settle: 0)
        try waitForPage(4, of: Self.pageCount, in: reader)
        // Pressed faster than the sheets turn, every press still counts.
        for _ in 0..<3 {
            try tapToolbarButton(localized("Next page"), in: reader)
            spin(0.05)
        }
        try waitForPage(7, of: Self.pageCount, in: reader)
        try tapToolbarButton(localized("Previous page"), in: reader)
        try waitForPage(6, of: Self.pageCount, in: reader)

        sheet = try openSheet(from: reader)
        enter("24", into: try XCTUnwrap(views(UITextField.self, in: sheet.view).first))
        try tapButton(localized("Go"), in: sheet)
        try waitUntilClosed(sheet, reader: reader)
        try waitForPage(24, of: Self.pageCount, in: reader)
        XCTAssertFalse(try toolbarButton(localized("Next page"), in: reader).isEnabled, "The last page has no next one")
        XCTAssertTrue(try toolbarButton(localized("Previous page"), in: reader).isEnabled)
        try tapToolbarButton(localized("Previous page"), in: reader)
        try waitForPage(23, of: Self.pageCount, in: reader)
        try closeWithTheCloseButton(reader)

        // The view and the page are kept for the next time.
        let second = try openReader(url, contentHash: contentHash, pageCount: Self.pageCount, page: 23)
        XCTAssertNotNil(paged(in: second))
        sheet = try openSheet(from: second)
        try chooseView(0, in: sheet)
        try waitUntilClosed(sheet, reader: second)
        XCTAssertNil(paged(in: second))
        try waitForPage(23, of: Self.pageCount, in: second)
        saveScreenshot("13-back-to-scroll")
    }

    @MainActor
    func testASearchTurnsToItsPageAndColoursTheMatch() throws {
        UserDefaults.standard.set(true, forKey: PdfChefReaderViewController.pageByPageKey)
        let reader = try openReader(try makeLongPDF(), contentHash: UUID().uuidString, pageCount: Self.pageCount, page: 1)
        let search = try XCTUnwrap(reader.navigationItem.searchController)
        search.isActive = true
        spin(0.6)
        search.searchBar.text = "page 17"
        reader.updateSearchResults(for: search)
        try waitForPage(17, of: Self.pageCount, in: reader)
        saveScreenshot("14-search")
    }

    @MainActor
    func testARightToLeftLanguageHangsThePagesOnTheRight() throws {
        PdfChefLocalization.setLanguage("ar-SA")
        defer { PdfChefLocalization.setLanguage("system") }
        UserDefaults.standard.set(true, forKey: PdfChefReaderViewController.pageByPageKey)
        let reader = try openReader(try makeLongPDF(), contentHash: UUID().uuidString, pageCount: Self.pageCount, page: 1)
        saveScreenshot("15-right-to-left")
        try tapToolbarButton(localized("Next page"), in: reader)
        spin(0.3)
        saveScreenshot("16-right-to-left-turning", settle: 0)
        try waitForPage(2, of: Self.pageCount, in: reader)
    }

    /// The pictures of the pages against the ones PDFKit makes itself, for every rotation and a crop box
    /// that does not start at zero; and a place on the page against its place in the picture.
    @MainActor
    func testPagePicturesAreTurnedAndCroppedAsPDFKitDoes() throws {
        for rotation in [0, 90, 180, 270] {
            let document = try XCTUnwrap(PDFDocument(data: makePDFData(pages: 1)))
            let page = try XCTUnwrap(document.page(at: 0))
            page.setBounds(CGRect(x: 40, y: 500, width: 520, height: 380), for: .cropBox)
            page.rotation = rotation
            let space = PdfChefPageSpace(page)
            XCTAssertEqual(space.size, rotation % 180 == 0 ? CGSize(width: 520, height: 380) : CGSize(width: 380, height: 520))
            let size = space.fitted(in: CGSize(width: 260, height: 260))
            let mine = PdfChefPagePictures.draw(page, size: size, region: CGRect(origin: .zero, size: size), scale: 1)
            let theirs = page.thumbnail(of: size, for: .cropBox)
            XCTAssertLessThan(try difference(mine, theirs), 0.03, "rotation \(rotation)")

            // Around the words the picture is dark, elsewhere it is not.
            let words = try XCTUnwrap(page.selection(for: page.bounds(for: .cropBox)))
            let shown = space.shown(words.bounds(for: page), width: size.width)
            XCTAssertTrue(CGRect(origin: .zero, size: size).insetBy(dx: -1, dy: -1).contains(shown), "rotation \(rotation): \(shown)")
            let part = PdfChefPagePictures.draw(page, size: size, region: shown, scale: 1)
            XCTAssertGreaterThan(try ink(part), 0.1, "rotation \(rotation)")
            let middle = CGPoint(x: words.bounds(for: page).midX, y: words.bounds(for: page).midY)
            let back = space.onPage(CGPoint(x: shown.midX, y: shown.midY), width: size.width)
            XCTAssertEqual(back.x, middle.x, accuracy: 0.01)
            XCTAssertEqual(back.y, middle.y, accuracy: 0.01)
        }
    }

    @MainActor
    private func paged(in reader: PdfChefReaderViewController) -> PdfChefReaderPagedViewController? {
        reader.children.compactMap { $0 as? PdfChefReaderPagedViewController }.first
    }

    @MainActor
    private func chooseView(_ segment: Int, in sheet: PdfChefReaderGoToViewController) throws {
        let control = try XCTUnwrap(views(UISegmentedControl.self, in: sheet.view).first, "The sheet has no choice of view")
        XCTAssertEqual(control.selectedSegmentIndex, 1 - segment)
        control.selectedSegmentIndex = segment
        control.sendActions(for: .valueChanged)
    }

    @MainActor
    private func toolbarButton(_ label: String, in reader: PdfChefReaderViewController) throws -> UIButton {
        try XCTUnwrap(
            (reader.toolbarItems ?? []).compactMap { $0.customView as? UIButton }.first { $0.accessibilityLabel == label },
            "The bottom bar has no button \(label)"
        )
    }

    @MainActor
    private func tapToolbarButton(_ label: String, in reader: PdfChefReaderViewController) throws {
        let button = try toolbarButton(label, in: reader)
        XCTAssertTrue(button.isEnabled, label)
        button.sendActions(for: .touchUpInside)
    }

    /// The grey of each pixel, 0 to 255, drawn on white.
    private func greys(_ image: UIImage) throws -> [UInt8] {
        let source = try XCTUnwrap(image.cgImage)
        var bytes = [UInt8](repeating: 255, count: source.width * source.height)
        let context = try XCTUnwrap(CGContext(
            data: &bytes, width: source.width, height: source.height, bitsPerComponent: 8, bytesPerRow: source.width,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
        ))
        context.draw(source, in: CGRect(x: 0, y: 0, width: source.width, height: source.height))
        return bytes
    }

    /// The share of black in a picture.
    private func ink(_ image: UIImage) throws -> Double {
        let all = try greys(image)
        return all.reduce(0) { $0 + Double(255 - $1) } / 255 / Double(all.count)
    }

    /// How far two pictures of one size are apart, from 0 to 1.
    private func difference(_ one: UIImage, _ other: UIImage) throws -> Double {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let same = UIGraphicsImageRenderer(size: one.size, format: format).image { _ in
            other.draw(in: CGRect(origin: .zero, size: one.size))
        }
        let (a, b) = (try greys(one), try greys(same))
        XCTAssertEqual(a.count, b.count)
        return zip(a, b).reduce(0) { $0 + abs(Double($1.0) - Double($1.1)) } / 255 / Double(max(1, a.count))
    }

    // MARK: Test files

    @MainActor
    private func makePDFData(pages: Int) -> Data {
        let renderer = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 600, height: 900))
        let attributes: [NSAttributedString.Key: Any] = [
            .font: UIFont.boldSystemFont(ofSize: 40),
            .foregroundColor: UIColor.black
        ]
        return renderer.pdfData { context in
            for number in 1...pages {
                context.beginPage()
                let text = "Go to test page \(number)" as NSString
                text.draw(at: CGPoint(x: 60, y: 80), withAttributes: attributes)
            }
        }
    }

    /// 24 pages with the outline in `rows`; "Milestones" is inside "Timeline".
    /// 24 pages of 600 by 900 with the bookmarks of `rows`, made with pdf-lib (5.9 kB), as base64.
    private static let bookmarkedPDF = """
        JVBERi0xLjcKJYGBgYEKCjYgMCBvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL0xlbmd0aCAxMDcKPj4Kc3RyZWFtCnicK+RyCuEyUADBon\
        QufY/UnLLUkszkRF1zA0sLEwsDcwtLBSMThZA0LhDpw2UIVmqoYGKhYGFooBCSy2VjYm7mZmRgbgIlTc2NzU2ALAMzQzNzM1MjA2NDO4WQLK4Q\
        LS7XEK5ALgDXERjbCmVuZHN0cmVhbQplbmRvYmoKCjggMCBvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL0xlbmd0aCAxMDcKPj4Kc3RyZW\
        FtCnicK+RyCuEyUADBonQufY/UnLLUkszkRF1LcxMjMwsjUzMLBSMThZA0LhDpw2UIVmqoYGKhYGFooBCSy2VjYm7mZmRgbgIlTc2NgVoNzA3M\
        DM3MzUyNDIyN7BRCsrhCtLhcQ7gCuQDWPBjZCmVuZHN0cmVhbQplbmRvYmoKCjEwIDAgb2JqCjw8Ci9GaWx0ZXIgL0ZsYXRlRGVjb2RlCi9MZW\
        5ndGggMTA3Cj4+CnN0cmVhbQp4nCvkcgrhMlAAwaJ0Ln2P1Jyy1JLM5ERdIwMDAwsDU0sLMwUjE4WQNC4Q6cNlCFZqqGBioWBhaKAQkstlY2Ju\
        5mZkYG4CJU3Njc1NgCwDM0MzczNTIwNjYzuFkCyuEC0u1xCuQC4Az7gYxwplbmRzdHJlYW0KZW5kb2JqCgoxMiAwIG9iago8PAovRmlsdGVyIC\
        9GbGF0ZURlY29kZQovTGVuZ3RoIDEwNgo+PgpzdHJlYW0KeJwr5HIK4TJQAMGidC59j9ScstSSzOREXUtzUwMTM0sjA3MFIxOFkDQuEOnDZQhW\
        aqhgYqFgYWigEJLLZWNibuYGVGYCJU3Njc1NgCwDM0MzczNTIwNjEzuFkCyuEC0u1xCuQC4A08oY0wplbmRzdHJlYW0KZW5kb2JqCgoxNCAwIG\
        9iago8PAovRmlsdGVyIC9GbGF0ZURlY29kZQovTGVuZ3RoIDEwNwo+PgpzdHJlYW0KeJwr5HIK4TJQAMGidC59j9ScstSSzOREXXNTcyNTY2Mz\
        CzMFIxOFkDQuEOnDZQhWaqhgYqFgYWigEJLLZWNibuZmZGBuAiVNzY3NTYAsAzNDM3MzUyMDY1M7hZAsrhAtLtcQrkAuANS3GNcKZW5kc3RyZW\
        FtCmVuZG9iagoKMTYgMCBvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL0xlbmd0aCAxMDcKPj4Kc3RyZWFtCnicK+RyCuEyUADBonQufY/U\
        nLLUkszkRF0LE1MDQwsDQwNzBSMThZA0LhDpw2UIVmqoYGKhYGFooBCSy2VjYm7mZmRgbgIlTc2NzU2ALAMzQzNzM1MjA2MzO4WQLK4QLS7XEK\
        5ALgDO8RjGCmVuZHN0cmVhbQplbmRvYmoKCjE4IDAgb2JqCjw8Ci9GaWx0ZXIgL0ZsYXRlRGVjb2RlCi9MZW5ndGggMTA3Cj4+CnN0cmVhbQp4\
        nCvkcgrhMlAAwaJ0Ln2P1Jyy1JLM5ERdCzNTSwtzQwtzCwUjE4WQNC4Q6cNlCFZqqGBioWBhaKAQkstlY2Ju5mZkYG4CJU3Njc1NgCwDM0Mzcz\
        NTIwNjczuFkCyuEC0u1xCuQC4A2cwY6AplbmRzdHJlYW0KZW5kb2JqCgoyMCAwIG9iago8PAovRmlsdGVyIC9GbGF0ZURlY29kZQovTGVuZ3Ro\
        IDEwNwo+PgpzdHJlYW0KeJwr5HIK4TJQAMGidC59j9ScstSSzOREXVMLIxMzMyNjYwsFIxOFkDQuEOnDZQhWaqhgYqFgYWigEJLLZWNibuZmZG\
        BuAiVNzY3NTYAsAzNDM3MzUyMDYws7hZAsrhAtLtcQrkAuANNDGNUKZW5kc3RyZWFtCmVuZG9iagoKMjIgMCBvYmoKPDwKL0ZpbHRlciAvRmxh\
        dGVEZWNvZGUKL0xlbmd0aCAxMDcKPj4Kc3RyZWFtCnicK+RyCuEyUADBonQufY/UnLLUkszkRF1DCxMLUyMTQ3NTBSMThZA0LhDpw2UIVmqoYG\
        KhYGFooBCSy2VjYm7mZmRgbgIlTc2NzU2ALAMzQzNzM1MjA2NLO4WQLK4QLS7XEK5ALgDSpBjUCmVuZHN0cmVhbQplbmRvYmoKCjI0IDAgb2Jq\
        Cjw8Ci9GaWx0ZXIgL0ZsYXRlRGVjb2RlCi9MZW5ndGggMTA5Cj4+CnN0cmVhbQp4nCvkcgrhMlAAwaJ0Ln2P1Jyy1JLM5ERdcwsLC0tDQwMzYw\
        UjE4WQNC4Q6cNlCFZqqGBioWBhaKAQkstlY2Ju5mZkYG4CJU3Njc1NgCwDM0MzczNTIwNjQ2MDO4WQLK4QLS7XEK5ALgAGYhk1CmVuZHN0cmVh\
        bQplbmRvYmoKCjI2IDAgb2JqCjw8Ci9GaWx0ZXIgL0ZsYXRlRGVjb2RlCi9MZW5ndGggMTA4Cj4+CnN0cmVhbQp4nCvkcgrhMlAAwaJ0Ln2P1J\
        yy1JLM5ERdS3NLYxMTSyNLBSMThZA0LhDpw2UIVmmoYGKhYGFooBCSy2VjYm7mZmRgbgIlTc2NzU2ALAMzQzNzM1MjA2NDY0M7hZAsrhAtLtcQ\
        rkAuAO/YGQsKZW5kc3RyZWFtCmVuZG9iagoKMjggMCBvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL0xlbmd0aCAxMDgKPj4Kc3RyZWFtCn\
        icLYoxCkJBDAX7d4rUgphks8kufCwExcJGyAVEvqJooYjn1y8yMEwxD6wSTBPPMxbb8fYeX5fjYa7BTXrv1UmN8oTJO8hvFbJGTZjyjsHCN8ph\
        f9coYd9iFw+vykWKLimvyBnWiT0+B8wZPAplbmRzdHJlYW0KZW5kb2JqCgozMCAwIG9iago8PAovRmlsdGVyIC9GbGF0ZURlY29kZQovTGVuZ3\
        RoIDEwOAo+PgpzdHJlYW0KeJwtirEKwmAMBvfvKTILpcmfNPkH6SBYHLoIeYEiVRQdKuLza0UOjhtuwS7BtPK8oD3M9/f8up6mxoPVa3E3KkZ5\
        xuoR8luFrFIVpnxga+FD4bC/u9Cwb7GLh3eFVVR7yhtyg33iiA8FSxk1CmVuZHN0cmVhbQplbmRvYmoKCjMyIDAgb2JqCjw8Ci9GaWx0ZXIgL0\
        ZsYXRlRGVjb2RlCi9MZW5ndGggMTA4Cj4+CnN0cmVhbQp4nCvkcgrhMlAAwaJ0Ln2P1Jyy1JLM5ERdc2NTUzNLEwtzBSMThZA0LhDpw2UIVmmo\
        YGKhYGFooBCSy2VjYm7mZmRgbgIlTc2NzU2ALAMzQzNzM1MjA2NDYxM7hZAsrhAtLtcQrkAuAO83GQwKZW5kc3RyZWFtCmVuZG9iagoKMzQgMC\
        BvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL0xlbmd0aCAxMDkKPj4Kc3RyZWFtCnicK+RyCuEyUADBonQufY/UnLLUkszkRF0LcwsTA0NT\
        c0NDBSMThZA0LhDpw2UIVmqoYGKhYGFooBCSy2VjYm7mZmRgbgIlTc2NzU2ALAMzQzNzM1MjA2NDY1M7hZAsrhAtLtcQrkAuAAOXGTEKZW5kc3\
        RyZWFtCmVuZG9iagoKMzYgMCBvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL0xlbmd0aCAxMDkKPj4Kc3RyZWFtCnicK+RyCuEyUADBonQu\
        fY/UnLLUkszkRF1LMzMLY2NjE0tjBSMThZA0LhDpw2UIVmqoYGKhYGFooBCSy2VjYm7mZmRgbgIlTc2NzU2ALAMzQzNzM1MjA2NDYzM7hZAsrh\
        AtLtcQrkAuAAebGT4KZW5kc3RyZWFtCmVuZG9iagoKMzggMCBvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL0xlbmd0aCAxMDgKPj4Kc3Ry\
        ZWFtCnicK+RyCuEyUADBonQufY/UnLLUkszkRF0jUwMLQyMDExMFIxOFkDQuEOnDZQhWaahgYqFgYWigEJLLZWNibuZmZGBuAiVNzY3NTYAsAz\
        NDM3MzUyMDY0NjczuFkCyuEC0u1xCuQC4A5gsY8wplbmRzdHJlYW0KZW5kb2JqCgo0MCAwIG9iago8PAovRmlsdGVyIC9GbGF0ZURlY29kZQov\
        TGVuZ3RoIDEwOAo+PgpzdHJlYW0KeJwtir0KwkAQBvvvKbYWJPt3t1dICkGxsAnsCwSJomhhEJ9fIzIwTDFPbBNMC/MF3WG6v6fX9TSuRaOYaj\
        MldcozFh8hv1XIGzVhygc2HnWvHP53CQv/FlepUYuyibWe8oZcYZcY8AEBKRktCmVuZHN0cmVhbQplbmRvYmoKCjQyIDAgb2JqCjw8Ci9GaWx0\
        ZXIgL0ZsYXRlRGVjb2RlCi9MZW5ndGggMTA5Cj4+CnN0cmVhbQp4nCvkcgrhMlAAwaJ0Ln2P1Jyy1JLM5ERdc3MjA0szMyNLUwUjE4WQNC4Q6c\
        NlCFZqqGBioWBhaKAQkstlY2Ju5mZkYG4CJU3Njc1NgCwDM0MzczNTIwNjQ2NLO4WQLK4QLS7XEK5ALgAHTBlACmVuZHN0cmVhbQplbmRvYmoK\
        CjQ0IDAgb2JqCjw8Ci9GaWx0ZXIgL0ZsYXRlRGVjb2RlCi9MZW5ndGggMTA5Cj4+CnN0cmVhbQp4nCvkcgrhMlAAwaJ0Ln2P1Jyy1JLM5ERdE1\
        MjUwNzI3MzIwUjE4WQNC4Q6cNlCFZqqGBioWBhaKAQkstlY2Ju5mZkYG4CJU3Njc1NgCwDM0MzczNTIwNjI2MDO4WQLK4QLS7XEK5ALgACeRkr\
        CmVuZHN0cmVhbQplbmRvYmoKCjQ2IDAgb2JqCjw8Ci9GaWx0ZXIgL0ZsYXRlRGVjb2RlCi9MZW5ndGggMTA3Cj4+CnN0cmVhbQp4nC2KPQoCUQ\
        wG++8UqQUxefl7hWwhKBY2Qi4gsoqihSKeX1dkYJhiHlgVmCaeZyy24+09vi7Hw9w9tLsGOzWjOmHyDvJbhaxTF6a6Y2kZm8Zpf3tq2rc4JDK8\
        sTaVgeqKmmFd2OMDBKcZMgplbmRzdHJlYW0KZW5kb2JqCgo0OCAwIG9iago8PAovRmlsdGVyIC9GbGF0ZURlY29kZQovTGVuZ3RoIDEwOQo+Pg\
        pzdHJlYW0KeJwr5HIK4TJQAMGidC59j9ScstSSzOREXRMLM0sDcwNLU0sFIxOFkDQuEOnDZQhWaqhgYqFgYWigEJLLZWNibuZmZGBuAiVNzY3N\
        TYAsAzNDM3MzUyMDYyNjIzuFkCyuEC0u1xCuQC4ACFAZPgplbmRzdHJlYW0KZW5kb2JqCgo1MCAwIG9iago8PAovRmlsdGVyIC9GbGF0ZURlY2\
        9kZQovTGVuZ3RoIDEwOQo+PgpzdHJlYW0KeJwr5HIK4TJQAMGidC59j9ScstSSzOREXXNLU0tTCyMTCyMFIxOFkDQuEOnDZQhWaqhgYqFgYWig\
        EJLLZWNibuZmZGBuAiVNzY3NTYAsAzNDM3MzUyMDYyNjYzuFkCyuEC0u1xCuQC4ACToZQQplbmRzdHJlYW0KZW5kb2JqCgo1MiAwIG9iago8PA\
        ovRmlsdGVyIC9GbGF0ZURlY29kZQovTGVuZ3RoIDEwNwo+PgpzdHJlYW0KeJwtijsKwgAQBft3iq0FcX/ZTSBYCBELG2EvIBJFiYUinl8jMjBM\
        MQ9sCkwzzwtWu3F6j6/r6bhUCcuuM0tSpzpj9h7yW4W8pVaY6o7eM7bK6X83aenf4pDIaJRNzddUN9QCQ+GADwX4GTkKZW5kc3RyZWFtCmVuZG\
        9iagoKNjAgMCBvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL1R5cGUgL09ialN0bQovTiAzNQovRmlyc3QgMjY1Ci9MZW5ndGggMTA0Nwo+\
        PgpzdHJlYW0KeJzVWN9v2zYQftdfcY/bwyDyyOOPIgiQxvYGbF2DdsC6Dn1wEyHwYEiDLRfZf7+PopzaWLJ1GPkwWOSR1Cfy4/nuRJ0mRUysLB\
        liEbLkVSQhHzV5il5RJK1tqkgbhjSkBRAtpF2A9KSDg4xpFlSamIFjzGeBY8EFHHtcLlC6FW0go3ExpMGlPBkhYwMkLudQRTLBOrKarGJIQ5YV\
        JDiaAOnRdJARTeAEuAicGDSBEwvpUAkJR1RpyCkSj6GgSQKaGn3sNuhAFxdN+9Mfv3fU3qzvu33Tfr+529OvUIWiN1BFquNUQxOTMFlkgM4InS\
        GcIZwhnCGcIZwhJkNMhpgMMRliMsRmiM0QmyE2Q2yGSIZ8aNrr4dCPUHlzedl83sv1elxvh/smb4omdNO+PozbTY++TFMfH7nZDXeH225HF6vl\
        aqWUV0o5i+KU4gXkNUpEYfRxjwPaKN7OBWPeKGWucG+Vi/P5mXR/wsr8/BISWJcwi4y1Ifcf101rLfMc/E984mXTvhruFuuxo68WLxg2o5mtxi\
        Ki3n8NBe269Tj8fzc38d8M/bM7PPvjV0M/Nu3bw8dx6qZB3bQv1/su3aH2u277qRs3t+umXfa3w92mv6f2501/1e83x4HzGZMFJTvadXh+NqQ3\
        3X447G5hSQk3zZwaj5N/g2ASsHOPAGCPpta+e/3xt+52gqbu8mH89u2YdpUH0tir7m6zfjk8wAEVftAJQRfJzq/6fhiTY042349gk3pu9oP/Tj\
        l6yy6wIFbVpRyKUU72GpTEFBarUtaqoJpFWRcZob8yZy7G2YtnMcbV17MtxjlYUTooXV/P5VwwONiy18HXdkFdzgclsHWOjanNmcv5oEZsFrxB\
        vNTmXNAHQwhR44RnanMu54PRR2NxOq39EuRyLsheBR1jlNqhjsu5II5SiM3scOqvy9mUc0FvRFxMHz6VKZfzQIRlqzQ+nnRtzgU90LlgjLGxdt\
        QwBV1Q4IL4pq5uzeU8ULMXwxxgbXU524Ie6FnBPFKOoDLnci5oBcbh2bvqei7ngohzJohxqrqey7mgDfgExzes1H5z23I+6ME2HUZDbduQcj7I\
        2hkfozG1X4PypA8e82Hgttntx5Q7nHj/sE6dkDs5weYen9yM2+6YTLJzMmdKFPGc+LFzQsjMCaI4jy8vH/Uz59/aH7uHMWUqp86iw6rHxGP77p\
        f31B+222ljU+PDkxTkuETKHclJ/ijlmOSvS97suk+PG83ru7P15zTnkwSOeoqneoqnetJP64lnndg5eSZJN8+Rk1Ny/ozcnEv9Yu1YPWfw1Kyd\
        5ecsnA/PEXCnBMIZgTkp+6UEHM7TzloUyZKXMIxn/5bzzdp/u9nF/Ndfzxo+WuDqaA5p7GTtc8PTf295fwLeRjAhCmVuZHN0cmVhbQplbmRvYm\
        oKCjYxIDAgb2JqCjw8Ci9TaXplIDYyCi9Sb290IDIgMCBSCi9JbmZvIDMgMCBSCi9GaWx0ZXIgL0ZsYXRlRGVjb2RlCi9UeXBlIC9YUmVmCi9M\
        ZW5ndGggMTY4Ci9XIFsgMSAyIDIgXQovSW5kZXggWyAwIDYyIF0KPj4Kc3RyZWFtCnicJck9DgFhFEbh+37z/z+DwWAwejvQiNI2JBIrsAaJVm\
        EPEo0d2IFCbRMS1cjN25w8yRGRtjWyEtFAYzSWxobkHA7kSbnAkfJglpQP86ECWBcqhL2lIjhCxXAeVAL3QKXwGiqD96Zy+GeqQLChOgh+VBfh\
        neoh2lMl4prqI35RAyQnaoh0TVVIv9QI2Y0aI99RE02tmWpmmrmm0SxQVCIoryJ/DLoabAplbmRzdHJlYW0KZW5kb2JqCgpzdGFydHhyZWYKNT\
        UzMAolJUVPRg==
        """

    @MainActor
    private func makeLongPDF() throws -> URL {
        // A file made ahead: PDFKit on iOS does not save an outline it was given in memory.
        let data = try XCTUnwrap(Data(base64Encoded: Self.bookmarkedPDF))
        let url = folder.appendingPathComponent("go-to-test.pdf")
        try data.write(to: url)
        // The reader opens the file, not this document: the file itself must carry the bookmarks.
        let written = try XCTUnwrap(PDFDocument(url: url))
        let read = PdfChefReaderBookmarks.read(written)
        if read.count != Self.rows.count {
            let first = written.outlineRoot?.child(at: 0)
            throw ScreenError(description: "The written test PDF gives \(read.count) bookmarks: "
                + "root \(written.outlineRoot == nil ? "missing" : "has \(written.outlineRoot?.numberOfChildren ?? -1) entries"), "
                + "first label \(first?.label ?? "nil"), destination \(first?.destination == nil ? "nil" : "set"), "
                + "destination page \(first?.destination?.page == nil ? "nil" : "set"), "
                + "action \(first?.action.map { String(describing: type(of: $0)) } ?? "nil"), "
                + "page index \(first?.destination?.page.map { written.index(for: $0) } ?? -2), locked \(written.isLocked)")
        }
        return url
    }

    // MARK: The reader

    /// Opens the reader the way the app does and waits until it has settled on `page`.
    @MainActor
    private func openReader(
        _ url: URL,
        contentHash: String,
        pageCount: Int,
        page: Int
    ) throws -> PdfChefReaderViewController {
        // The app may still be coming to the front when the first test starts.
        try waitUntil("the app's window is on the screen", timeout: 20) { self.keyWindow()?.rootViewController != nil }
        var top = try XCTUnwrap(keyWindow()?.rootViewController)
        while let presented = top.presentedViewController, !presented.isBeingDismissed { top = presented }

        let size = try Data(contentsOf: url).count
        let presentation = PdfChefDocumentPresentation()
        self.presentation = presentation
        presenter = top
        presentation.presentReader(
            documentURL: url,
            displayName: url.lastPathComponent,
            documentSizeBytes: Int64(size),
            contentHash: contentHash,
            from: top,
            share: { _ in },
            canVerifySignatures: false,
            verifySignatures: { _ in },
            prepareLargeDocument: { _, _, _ in },
            completion: { [weak self] result in
                guard case .success(let value) = result else {
                    XCTFail("The reader was not presented: \(result)")
                    return
                }
                self?.results.append(value)
            }
        )
        let shown = try XCTUnwrap(top.presentedViewController as? PdfChefReaderNavigationController)
        navigation = shown
        let reader = try XCTUnwrap(shown.viewControllers.first as? PdfChefReaderViewController)
        try waitUntil("the reader is on the screen") {
            reader.viewIfLoaded?.window != nil && !shown.isBeingPresented && reader.transitionCoordinator == nil
        }
        try waitForPage(page, of: pageCount, in: reader, timeout: 15)
        // The reader puts its first page in place one more time after it has appeared.
        spin(0.5)
        try waitForPage(page, of: pageCount, in: reader)
        return reader
    }

    /// The page count in the bottom bar: the one control there that is not a UIButton.
    @MainActor
    private func pagePill(of reader: PdfChefReaderViewController) throws -> UIControl {
        for item in reader.toolbarItems ?? [] {
            if let control = item.customView as? UIControl, !(control is UIButton) { return control }
        }
        throw ScreenError(description: "The bottom bar has no page count")
    }

    /// Both what the page count says and the page PDFKit shows.
    @MainActor
    private func waitForPage(
        _ page: Int,
        of pageCount: Int,
        in reader: PdfChefReaderViewController,
        timeout: TimeInterval = 10
    ) throws {
        let pill = try pagePill(of: reader)
        let pdfView = try XCTUnwrap(views(PDFView.self, in: reader.view).first)
        let expected = localized("%lld of %lld", page, pageCount)
        func shownText() -> String? { views(UILabel.self, in: pill).first?.text }
        func shownPage() -> Int? {
            if let paged = paged(in: reader) {
                // The page asked for, once its sheet lies flat.
                let screen = paged.children.compactMap { $0 as? UIPageViewController }.first?.viewControllers?.first
                return screen?.viewIfLoaded?.window == nil ? nil : paged.page + 1
            }
            guard let document = pdfView.document, let current = pdfView.currentPage else { return nil }
            return document.index(for: current) + 1
        }
        guard poll(timeout, { shownText() == expected && shownPage() == page }) else {
            saveScreenshot("failed-waiting-for-page-\(page)")
            throw ScreenError(description: "Expected page \(page) of \(pageCount). The page count says "
                + "\(shownText() ?? "nothing"), PDFKit shows page \(shownPage().map { String($0) } ?? "none")")
        }
    }

    @MainActor
    private func closeWithTheCloseButton(_ reader: PdfChefReaderViewController) throws {
        try waitUntil("the reader is idle") {
            reader.presentedViewController == nil && reader.transitionCoordinator == nil
        }
        let before = results.count
        let close = try XCTUnwrap(reader.navigationItem.leftBarButtonItem)
        let action = try XCTUnwrap(close.action)
        XCTAssertTrue(UIApplication.shared.sendAction(action, to: close.target, from: close, for: nil))
        try waitUntil("the reader has closed") {
            self.results.count > before && self.presenter?.presentedViewController == nil
        }
        guard case .closed? = results.last else {
            return XCTFail("Close did not report that the reader was closed")
        }
    }

    // MARK: The sheet

    @MainActor
    private func openSheet(from reader: PdfChefReaderViewController) throws -> PdfChefReaderGoToViewController {
        try waitUntil("the reader is idle") {
            reader.presentedViewController == nil && reader.transitionCoordinator == nil
        }
        try pagePill(of: reader).sendActions(for: .touchUpInside)
        try waitUntil("the Go to sheet is open") {
            guard let sheet = reader.presentedViewController as? PdfChefReaderGoToViewController else { return false }
            return sheet.viewIfLoaded?.window != nil && !sheet.isBeingPresented && sheet.transitionCoordinator == nil
        }
        spin(0.3)
        return try XCTUnwrap(reader.presentedViewController as? PdfChefReaderGoToViewController)
    }

    @MainActor
    private func waitUntilClosed(
        _ sheet: PdfChefReaderGoToViewController,
        reader: PdfChefReaderViewController
    ) throws {
        try waitUntil("the Go to sheet has closed") {
            sheet.presentingViewController == nil
                && reader.presentedViewController == nil
                && reader.transitionCoordinator == nil
        }
    }

    @MainActor
    private func enter(_ text: String, into field: UITextField) {
        field.text = text
        // Setting the text does not report a change, as typing does.
        field.sendActions(for: .editingChanged)
    }

    @MainActor
    private func buttonTitles(in sheet: PdfChefReaderGoToViewController) -> [String] {
        views(UIButton.self, in: sheet.view).compactMap { $0.configuration?.title }
    }

    @MainActor
    private func tapButton(_ title: String, in sheet: PdfChefReaderGoToViewController) throws {
        let button = try XCTUnwrap(
            views(UIButton.self, in: sheet.view).first(where: { $0.configuration?.title == title }),
            "The sheet has no button \(title)"
        )
        XCTAssertTrue(button.isEnabled)
        button.sendActions(for: .touchUpInside)
    }

    /// The row as the table shows it, scrolled into view first.
    @MainActor
    private func visibleCell(at index: Int, in table: UITableView) throws -> UITableViewCell {
        let indexPath = IndexPath(row: index, section: 0)
        var cell: UITableViewCell?
        try waitUntil("bookmark row \(index) is shown") {
            table.scrollToRow(at: indexPath, at: .none, animated: false)
            table.layoutIfNeeded()
            cell = table.cellForRow(at: indexPath)
            return cell != nil
        }
        return try XCTUnwrap(cell)
    }

    // MARK: Screen

    @MainActor
    private func keyWindow() -> UIWindow? {
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes
        where scene.activationState == .foregroundActive {
            if let window = scene.keyWindow { return window }
        }
        return nil
    }

    @MainActor
    private func views<Wanted: UIView>(_ type: Wanted.Type, in root: UIView) -> [Wanted] {
        var found: [Wanted] = []
        for view in root.subviews {
            if let match = view as? Wanted { found.append(match) }
            found.append(contentsOf: views(type, in: view))
        }
        return found
    }

    /// Lets the main run loop work, so animations, layout and main-queue blocks go on.
    @MainActor
    private func spin(_ seconds: TimeInterval) {
        RunLoop.current.run(until: Date().addingTimeInterval(seconds))
    }

    @MainActor
    private func poll(_ timeout: TimeInterval, _ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            guard Date() < deadline else { return false }
            spin(0.05)
        }
        return true
    }

    @MainActor
    private func waitUntil(_ what: String, timeout: TimeInterval = 10, _ condition: () -> Bool) throws {
        guard poll(timeout, condition) else {
            saveScreenshot("failed-waiting")
            throw ScreenError(description: "Waited \(timeout) seconds, but not true: \(what)")
        }
    }

    /// Takes down the reader and any sheet over it, also after a failed step.
    @MainActor
    private func dismissReader() {
        if let presenter, let navigation, presenter.presentedViewController === navigation {
            _ = poll(5) { navigation.transitionCoordinator == nil && !navigation.isBeingPresented }
            if presenter.presentedViewController === navigation, !navigation.isBeingDismissed {
                presenter.dismiss(animated: false)
            }
            _ = poll(10) { presenter.presentedViewController == nil }
        }
        presentation = nil
        results = []
    }

    /// For a person to look at. A picture that cannot be made or saved never fails the test.
    @MainActor
    private func saveScreenshot(_ name: String, settle: TimeInterval = 0.7) {
        // PDFKit draws its pages a moment after they come on the screen.
        spin(settle)
        guard let window = keyWindow() else {
            print("GOTO-SHOT not taken, no window: \(name)")
            return
        }
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            _ = window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)

        guard let png = image.pngData() else { return }
        var folders = [URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("goto-shots", isDirectory: true)]
        if let chosen = ProcessInfo.processInfo.environment["GOTO_SHOTS_DIR"], !chosen.isEmpty {
            folders.insert(URL(fileURLWithPath: chosen, isDirectory: true), at: 0)
        }
        for folder in folders {
            let file = folder.appendingPathComponent("\(name).png")
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try png.write(to: file)
                print("GOTO-SHOT \(file.path)")
                return
            } catch {
                print("GOTO-SHOT not saved in \(folder.path): \(error.localizedDescription)")
            }
        }
    }
}
