import Foundation
import UniformTypeIdentifiers

extension Notification.Name {
    static let pdfChefPendingImportReady = Notification.Name("PdfChefPendingImportReady")
}

/// Handles Open In before the provider URL can disappear, then queues only an opaque ref.
final class PdfChefDocumentInbox {
    /// Why a file from another app did not open.
    enum Failure: Equatable {
        case notPDF
        /// Zero bytes: trying the same file again cannot help.
        case empty
        case notKept

        var message: String {
            switch self {
            case .notPDF: return localized("PDF Chef opens PDF files only.")
            case .empty: return localized("This file is empty. Choose another PDF.")
            case .notKept: return localized("This file could not be opened. Please try again.")
            }
        }
    }

    /// Called on the main queue, so the scene can say why a file did not open.
    var failureHandler: ((Failure) -> Void)?
    private let workQueue = DispatchQueue(label: "com.dhananjaytech.pdfchef.document-inbox", qos: .userInitiated)
    private let storeProvider: () throws -> PdfChefDocumentStore
    private let inboxDirectoryProvider: () -> URL?

    init(storeProvider: @escaping () throws -> PdfChefDocumentStore = {
        try PdfChefDocumentStore.sharedResult.get()
    }, inboxDirectoryProvider: @escaping () -> URL? = {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)
            .first?
            .appendingPathComponent("Inbox", isDirectory: true)
    }) {
        self.storeProvider = storeProvider
        self.inboxDirectoryProvider = inboxDirectoryProvider
    }

    func accept(url: URL) {
        guard url.isFileURL else { return }
        workQueue.async {
            if self.retain(url: url) {
                // Warm imports are signalled only after their durable queue commit.
                NotificationCenter.default.post(name: .pdfChefPendingImportReady, object: nil)
            }
        }
    }

    /// Cold-start copies that iOS already made for the app use this before the bridge is
    /// created, so the first JavaScript pending-import read sees the committed queue entry.
    /// A file opened in place uses `accept`, as it may still have to download.
    @discardableResult
    func acceptSynchronously(url: URL) -> Bool {
        guard url.isFileURL else { return false }
        return retain(url: url)
    }

    private func retain(url: URL) -> Bool {
        let scoped = url.startAccessingSecurityScopedResource()
        defer {
            if scoped { url.stopAccessingSecurityScopedResource() }
        }
        let coordinator = NSFileCoordinator(filePresenter: nil)
        var coordinationError: NSError?
        var operationError: Error?
        var notPDF = false
        var empty = false
        var committed = false
        coordinator.coordinate(readingItemAt: url, options: .withoutChanges, error: &coordinationError) { coordinatedURL in
            do {
                guard let name = Self.keptPDFName(for: coordinatedURL) else {
                    notPDF = true
                    return
                }
                // An empty file has nothing to read; the web app would skip the native reader
                // and leave the Open-In cover up. Say it is empty instead.
                guard try Self.hasContent(coordinatedURL) else {
                    empty = true
                    return
                }
                let store = try storeProvider()
                let kept = try store.copyIn(
                    url: coordinatedURL,
                    name: name,
                    mimeType: "application/pdf",
                    enqueuePending: true
                )
                // The same file opened again reopens the copy already kept. It is queued before
                // the new copy goes, so a crash in between keeps both rather than neither.
                if let earlier = try store.keptCopy(of: kept) {
                    try store.enqueuePending(earlier)
                    try store.delete(ref: kept.ref)
                }
                committed = true
            } catch {
                operationError = error
            }
        }
        if coordinationError != nil || operationError != nil {
            // Never log provider URLs, filenames, bookmarks, or other document metadata.
            NSLog("PDF Chef could not retain an incoming document.")
        }
        if !committed {
            let failure: Failure = notPDF ? .notPDF : empty ? .empty : .notKept
            DispatchQueue.main.async { self.failureHandler?(failure) }
        }
        // iOS made this copy for the app alone and the Inbox is not shown anywhere. A copy
        // kept after a failed open (a full disk, a file that is not a PDF) stayed for good.
        removeOwnedInboxSourceIfNeeded(url)
        return committed
    }

    /// The name to keep a handed-over file under when it is a PDF, or nil when it is not.
    /// A PDF saved without ".pdf" (a chat or mail attachment) is judged by its first bytes and
    /// gets the extension; a file whose extension names another known type is not a PDF.
    static func keptPDFName(for url: URL) -> String? {
        let name = url.lastPathComponent
        let type = url.pathExtension.isEmpty ? nil : UTType(filenameExtension: url.pathExtension)
        if type?.conforms(to: .pdf) == true { return name }
        guard type == nil || type?.isDeclared == false,
              startsWithPDFHeader(url) else { return nil }
        return name + ".pdf"
    }

    /// An untyped file is kept as a PDF only when it starts with "%PDF-", after an optional
    /// UTF-8 byte-order mark or whitespace, as on Android. The 1 KB search the store uses for
    /// files already kept let a text or HTML file that mentions "%PDF-" in through.
    static func startsWithPDFHeader(_ url: URL) -> Bool {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? handle.close() }
        guard var bytes = try? handle.read(upToCount: 64).map({ [UInt8]($0) }) else { return false }
        if bytes.starts(with: [0xEF, 0xBB, 0xBF]) { bytes.removeFirst(3) }
        let header = bytes.drop(while: { $0 == 0x20 || $0 == 0x09 || $0 == 0x0A || $0 == 0x0D })
        return header.starts(with: Array("%PDF-".utf8))
    }

    private static func hasContent(_ url: URL) throws -> Bool {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        return try !(handle.read(upToCount: 1) ?? Data()).isEmpty
    }

    /// When iOS gives an app a copied Open-In document, that handoff lives in
    /// Documents/Inbox. The durable store now owns the bytes, so discard only
    /// that app-container copy. Provider files and all other URLs remain owned
    /// by their source and must never be removed here.
    private func removeOwnedInboxSourceIfNeeded(_ url: URL) {
        guard let inboxDirectory = inboxDirectoryProvider() else { return }
        let ownedRoot = inboxDirectory.standardizedFileURL.resolvingSymlinksInPath()
        let candidate = url.standardizedFileURL.resolvingSymlinksInPath()
        guard candidate.path.hasPrefix(ownedRoot.path + "/") else { return }
        try? FileManager.default.removeItem(at: url)
    }
}
