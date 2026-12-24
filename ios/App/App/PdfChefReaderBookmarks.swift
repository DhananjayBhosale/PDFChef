import PDFKit

/// One of the PDF's own bookmarks, as the reader's "Go to" sheet lists it. A plain value: it
/// keeps no PDFKit object, so neither the list nor the sheet holds the document.
struct PdfChefReaderBookmark: Equatable {
    let title: String
    /// 1-based page.
    let page: Int
    /// 0 for a top-level entry.
    let level: Int
    /// The place on the page, in the page's own coordinates; nil for the top of the page.
    var point: CGPoint?

    init(title: String, page: Int, level: Int, point: CGPoint? = nil) {
        self.title = title
        self.page = page
        self.level = level
        self.point = point
    }
}

/// Reads the bookmarks and the page number a person types. Mirrors services/readerBookmarks.ts.
enum PdfChefReaderBookmarks {
    /// A list longer than this is cut: the sheet is a way to jump, not a second document.
    static let maximumCount = 2000
    /// Entries looked at, shown or not, so a file full of entries that lead nowhere ends too.
    static let maximumEntriesRead = 10_000
    static let maximumDepth = 32
    static let maximumLevel = 12
    static let maximumTitleLength = 300

    /// Bookmarks that lead to a page of this file, in the PDF's order. Call it while nothing else
    /// uses the document (the reader does, on its loading queue): PDFKit is not thread-safe.
    static func read(_ document: PDFDocument) -> [PdfChefReaderBookmark] {
        guard !document.isLocked, let root = document.outlineRoot else { return [] }
        // Many entries share a page, and PDFKit looks through its pages for each answer.
        var pageNumbers: [PDFPage: Int] = [:]
        return flatten(
            root,
            childCount: { (node: PDFOutline) -> Int in node.numberOfChildren },
            child: { (node: PDFOutline, index: Int) -> PDFOutline? in node.child(at: index) },
            titleOf: { (node: PDFOutline) -> String? in node.label },
            targetOf: { (node: PDFOutline) -> (page: Int, point: CGPoint?)? in
                // Website and other-file actions have no page here and are left out.
                guard let destination = node.destination ?? (node.action as? PDFActionGoTo)?.destination,
                      let page = destination.page else { return nil }
                let number: Int
                if let known = pageNumbers[page] {
                    number = known
                } else {
                    let index = document.index(for: page)
                    guard index >= 0, index < document.pageCount else { return nil }
                    number = index + 1
                    pageNumbers[page] = number
                }
                return (page: number, point: place(of: destination, on: page))
            }
        )
    }

    /// Where on the page an entry leads. Many files leave the place out (PDFKit then gives a huge
    /// number) or write 0, the bottom edge: those open at the top of the page.
    private static func place(of destination: PDFDestination, on page: PDFPage) -> CGPoint? {
        let bounds = page.bounds(for: .cropBox)
        let point = destination.point
        guard point.y > bounds.minY, point.y <= bounds.maxY else { return nil }
        let xIsOnPage = point.x >= bounds.minX && point.x <= bounds.maxX
        return CGPoint(x: xIsOnPage ? point.x : bounds.minX, y: point.y)
    }

    /// Walks an outline into a flat list. An entry without a title or a page of this file is left
    /// out, and its sub-entries take its level. An entry met twice (a loop) is read once.
    static func flatten<Node: AnyObject>(
        _ root: Node,
        childCount: (Node) -> Int,
        child: (Node, Int) -> Node?,
        titleOf: (Node) -> String?,
        targetOf: (Node) -> (page: Int, point: CGPoint?)?
    ) -> [PdfChefReaderBookmark] {
        var bookmarks: [PdfChefReaderBookmark] = []
        // Keeps the entries alive: a freed one could give its identity to the next.
        var seen: [ObjectIdentifier: Node] = [ObjectIdentifier(root): root]
        var entriesRead = 0
        // The entries being walked, outermost first; `level` is where their sub-entries are shown.
        var path: [(node: Node, next: Int, count: Int, level: Int)] = [
            (node: root, next: 0, count: childCount(root), level: 0)
        ]
        while let parent = path.last {
            guard bookmarks.count < maximumCount, entriesRead < maximumEntriesRead else { break }
            guard parent.next < parent.count else {
                path.removeLast()
                continue
            }
            path[path.count - 1].next += 1
            entriesRead += 1
            guard let node = child(parent.node, parent.next),
                  seen.updateValue(node, forKey: ObjectIdentifier(node)) == nil else { continue }
            let title = cleanTitle(titleOf(node))
            let target = title.isEmpty ? nil : targetOf(node)
            if let target {
                bookmarks.append(PdfChefReaderBookmark(
                    title: title,
                    page: target.page,
                    level: parent.level,
                    point: target.point
                ))
            }
            if path.count < maximumDepth {
                let level = target == nil ? parent.level : min(maximumLevel, parent.level + 1)
                path.append((node: node, next: 0, count: childCount(node), level: level))
            }
        }
        return bookmarks
    }

    private static func cleanTitle(_ title: String?) -> String {
        let words = (title ?? "").prefix(maximumTitleLength * 4).split(whereSeparator: { $0.isWhitespace })
        return String(words.joined(separator: " ").prefix(maximumTitleLength))
    }

    /// The bookmark the reader is in: the one that starts latest at or before `page`; nil before
    /// the first.
    static func currentIndex(in bookmarks: [PdfChefReaderBookmark], page: Int) -> Int? {
        var current: Int?
        for (index, bookmark) in bookmarks.enumerated() where bookmark.page <= page {
            if let found = current, bookmark.page < bookmarks[found].page { continue }
            current = index
        }
        return current
    }

    /// The page a person typed, or nil when it is not a page of this file. Digits of any script
    /// count (a Hindi or Arabic keyboard types its own), spaces around the number do not.
    static func pageNumber(from text: String, pageCount: Int) -> Int? {
        let typed = Array(text.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars)
        guard !typed.isEmpty, typed.count <= 9 else { return nil }
        var page = 0
        for scalar in typed {
            guard scalar.properties.generalCategory == .decimalNumber,
                  let digit = scalar.properties.numericValue else { return nil }
            page = page * 10 + Int(digit)
        }
        return page >= 1 && page <= pageCount ? page : nil
    }
}

/// The page each PDF was left on, while the app runs. In memory only: nothing is written to disk,
/// so there is no reading history to find or to clear. Mirrors services/readerPlace.ts.
struct PdfChefReadingPlaces {
    static let maximumCount = 50
    /// Oldest first.
    private var places: [(key: String, page: Int)] = []

    func page(for key: String) -> Int? {
        places.first { $0.key == key }?.page
    }

    mutating func remember(_ page: Int, for key: String) {
        places.removeAll { $0.key == key }
        // Page 1 is where every PDF opens anyway.
        if page > 1 { places.append((key: key, page: page)) }
        if places.count > Self.maximumCount { places.removeFirst(places.count - Self.maximumCount) }
    }
}
