import PDFKit
import XCTest
@testable import App

final class PdfChefReaderGoToTests: XCTestCase {
    private final class Entry {
        let title: String?
        let page: Int?
        var children: [Entry]

        init(_ title: String?, page: Int? = nil, _ children: [Entry] = []) {
            self.title = title
            self.page = page
            self.children = children
        }
    }

    private func flatten(_ root: Entry) -> [PdfChefReaderBookmark] {
        PdfChefReaderBookmarks.flatten(
            root,
            childCount: { (entry: Entry) -> Int in entry.children.count },
            child: { (entry: Entry, index: Int) -> Entry? in entry.children[index] },
            titleOf: { (entry: Entry) -> String? in entry.title },
            targetOf: { (entry: Entry) -> (page: Int, point: CGPoint?)? in
                guard let page = entry.page else { return nil }
                return (page: page, point: nil)
            }
        )
    }

    func testBookmarksKeepTheirOrderAndLevels() {
        let root = Entry(nil, [
            Entry("Budget", page: 2, [Entry("Costs", page: 3)]),
            Entry("Timeline", page: 4)
        ])
        XCTAssertEqual(flatten(root), [
            PdfChefReaderBookmark(title: "Budget", page: 2, level: 0),
            PdfChefReaderBookmark(title: "Costs", page: 3, level: 1),
            PdfChefReaderBookmark(title: "Timeline", page: 4, level: 0)
        ])
        XCTAssertEqual(flatten(Entry(nil)), [])
    }

    func testAnEntryWithoutATitleOrAPageIsLeftOutAndItsSubEntriesTakeItsLevel() {
        let root = Entry(nil, [
            Entry("Website", [Entry("Inside", page: 5)]),
            Entry(" \n ", page: 6)
        ])
        XCTAssertEqual(flatten(root), [PdfChefReaderBookmark(title: "Inside", page: 5, level: 0)])
    }

    func testTitlesAreTrimmedAndCapped() {
        let root = Entry(nil, [
            Entry("  Part\t1\n of  2 ", page: 1),
            Entry(String(repeating: "a", count: 5000), page: 1)
        ])
        let titles = flatten(root).map(\.title)
        XCTAssertEqual(titles.first, "Part 1 of 2")
        XCTAssertEqual(titles.last?.count, PdfChefReaderBookmarks.maximumTitleLength)
    }

    func testAVeryLongListIsCut() {
        let many = (0..<2500).map { Entry("Entry \($0)", page: 1) }
        XCTAssertEqual(flatten(Entry(nil, many)).count, PdfChefReaderBookmarks.maximumCount)

        // Entries that lead nowhere count too, so the page after them is not reached.
        let nowhere = (0..<PdfChefReaderBookmarks.maximumEntriesRead).map { _ in Entry("Nowhere") }
        XCTAssertEqual(flatten(Entry(nil, nowhere + [Entry("Late", page: 1)])), [])
    }

    func testDepthAndLevelAreLimited() {
        var deepest = Entry("Depth 40", page: 1)
        for depth in (1..<40).reversed() {
            deepest = Entry("Depth \(depth)", page: 1, [deepest])
        }
        let bookmarks = flatten(Entry(nil, [deepest]))
        XCTAssertEqual(bookmarks.count, PdfChefReaderBookmarks.maximumDepth)
        XCTAssertEqual(bookmarks.last?.level, PdfChefReaderBookmarks.maximumLevel)
    }

    func testALoopIsReadOnce() {
        let first = Entry("First", page: 1)
        let second = Entry("Second", page: 2, [first])
        first.children = [second]
        defer { first.children = [] }
        XCTAssertEqual(flatten(Entry(nil, [first, second])).map(\.title), ["First", "Second"])
    }

    func testReadsTheBookmarksOfAPDF() throws {
        let document = PDFDocument()
        for index in 0..<3 { document.insert(PDFPage(), at: index) }
        XCTAssertEqual(PdfChefReaderBookmarks.read(document), [])

        let page = try XCTUnwrap(document.page(at: 2))
        let bounds = page.bounds(for: .cropBox)
        let place = CGPoint(x: bounds.minX, y: bounds.midY)
        let root = PDFOutline()
        let direct = PDFOutline()
        direct.label = "Direct"
        direct.destination = PDFDestination(page: page, at: place)
        let website = PDFOutline()
        website.label = "Website"
        website.action = PDFActionURL(url: try XCTUnwrap(URL(string: "https://example.com")))
        root.insertChild(direct, at: 0)
        root.insertChild(website, at: 1)
        document.outlineRoot = root

        XCTAssertEqual(PdfChefReaderBookmarks.read(document), [
            PdfChefReaderBookmark(title: "Direct", page: 3, level: 0, point: place)
        ])
    }

    func testTheCurrentBookmarkIsTheOneThatStartsLatestAtOrBeforeThePage() {
        let bookmarks = [2, 5, 5, 3, 9].map { PdfChefReaderBookmark(title: "Page \($0)", page: $0, level: 0) }
        XCTAssertNil(PdfChefReaderBookmarks.currentIndex(in: bookmarks, page: 1))
        XCTAssertEqual(PdfChefReaderBookmarks.currentIndex(in: bookmarks, page: 2), 0)
        XCTAssertEqual(PdfChefReaderBookmarks.currentIndex(in: bookmarks, page: 4), 3)
        XCTAssertEqual(PdfChefReaderBookmarks.currentIndex(in: bookmarks, page: 8), 2)
        XCTAssertNil(PdfChefReaderBookmarks.currentIndex(in: [], page: 8))
    }

    func testATypedPageMustBeAPageOfTheFile() {
        let page = { (text: String) in PdfChefReaderBookmarks.pageNumber(from: text, pageCount: 36) }
        XCTAssertEqual(page("1"), 1)
        XCTAssertEqual(page(" 36 "), 36)
        XCTAssertEqual(page("007"), 7)
        XCTAssertEqual(page("१२"), 12)
        XCTAssertEqual(page("٣٦"), 36)
        for text in ["", " ", "0", "37", "-1", "1.5", "2a", "½", "五", "9999999999"] {
            XCTAssertNil(page(text), text)
        }
    }

    func testAReadingPlaceIsKeptUntilThePDFIsBackOnPageOne() {
        var places = PdfChefReadingPlaces()
        XCTAssertNil(places.page(for: "a"))
        places.remember(14, for: "a")
        places.remember(3, for: "b")
        XCTAssertEqual(places.page(for: "a"), 14)
        places.remember(15, for: "a")
        XCTAssertEqual(places.page(for: "a"), 15)
        places.remember(1, for: "a")
        XCTAssertNil(places.page(for: "a"))
        XCTAssertEqual(places.page(for: "b"), 3)
    }

    func testTheOldestReadingPlaceIsDroppedFirst() {
        var places = PdfChefReadingPlaces()
        for index in 0..<PdfChefReadingPlaces.maximumCount { places.remember(2, for: "\(index)") }
        // Read again, so it is no longer the oldest.
        places.remember(5, for: "0")
        places.remember(2, for: "new")
        XCTAssertEqual(places.page(for: "0"), 5)
        XCTAssertNil(places.page(for: "1"))
        XCTAssertEqual(places.page(for: "2"), 2)
        XCTAssertEqual(places.page(for: "new"), 2)
    }

    func testEveryGoToTextHasATranslationInEveryLanguage() {
        let languages = ["ar", "da", "de", "en", "es", "es-419", "fr", "fr-CA", "hi", "id", "it", "ja", "ko", "nl",
                         "pl", "pt-BR", "pt-PT", "ru", "sv", "tr", "zh-Hans", "zh-Hant"]
        let texts = ["Go to", "%@. Go to a page", "of %lld", "Go", "Enter a page from 1 to %lld.",
                     "Back to page %lld", "Bookmarks", "%@, page %lld"]
        for language in languages {
            let bundle = PdfChefLocalization.bundle(for: language)
            for text in texts {
                XCTAssertNotEqual(bundle.localizedString(forKey: text, value: "\u{1}", table: nil), "\u{1}", "\(language): \(text)")
            }
        }
    }
}
