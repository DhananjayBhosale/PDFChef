import UIKit
import UniformTypeIdentifiers
import WebKit

/// A PDF opened from another app (Files, Mail, WhatsApp) shows the reader first. Until the
/// web app has started and the reader is up, this plain cover hides Home and the tools, so
/// they never flash before the document.
final class PdfChefOpenInCover {
    static let shared = PdfChefOpenInCover()

    /// Once the file is kept, the cover never outlasts this, even if the web app takes another
    /// path (its own reader, an error) and never presents the native reader.
    static let safetyTimeout: TimeInterval = 6
    /// A slow copy from iCloud or another provider keeps the cover up this long at most.
    static let copyTimeout: TimeInterval = 60

    private weak var coverView: UIView?
    private var generation = 0
    private var timeout: DispatchWorkItem?
    private var keptObserver: NSObjectProtocol?
    private let safetyTimeout: TimeInterval
    private let copyTimeout: TimeInterval

    init(safetyTimeout: TimeInterval = PdfChefOpenInCover.safetyTimeout,
         copyTimeout: TimeInterval = PdfChefOpenInCover.copyTimeout) {
        self.safetyTimeout = safetyTimeout
        self.copyTimeout = copyTimeout
        // A warm open copies the file after the cover goes up; its limit starts once it is kept.
        keptObserver = NotificationCenter.default.addObserver(
            forName: .pdfChefPendingImportReady,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.fileKept()
        }
    }

    deinit {
        if let keptObserver { NotificationCenter.default.removeObserver(keptObserver) }
    }

    var isShowing: Bool { coverView != nil }

    /// Whether an incoming URL is a document the reader will open, judged by its name only,
    /// so the cover can go up before the file is copied.
    static func covers(_ url: URL) -> Bool {
        guard url.isFileURL else { return false }
        return UTType(filenameExtension: url.pathExtension)?.conforms(to: .pdf) == true
    }

    /// `fileKept` is true when the file was copied before the cover went up (a cold open).
    func show(in window: UIWindow?, fileKept: Bool = false) {
        dispatchPrecondition(condition: .onQueue(.main))
        guard let window, coverView == nil else { return }
        let cover = UIView(frame: window.bounds)
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cover.overrideUserInterfaceStyle = PdfChefAppearance.style
        // The reader's own paper, so the reader appears in place without a change of colour.
        cover.backgroundColor = PdfChefBrand.paper
        cover.accessibilityViewIsModal = true

        let spinner = UIActivityIndicatorView(style: .medium)
        spinner.translatesAutoresizingMaskIntoConstraints = false
        spinner.hidesWhenStopped = true
        cover.addSubview(spinner)
        NSLayoutConstraint.activate([
            spinner.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: cover.centerYAnchor),
        ])
        window.addSubview(cover)
        coverView = cover

        generation += 1
        let shown = generation
        // A quick open never shows the spinner; a slow one says something is happening.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak spinner, weak self] in
            guard self?.generation == shown else { return }
            spinner?.startAnimating()
        }
        scheduleTimeout(fileKept ? safetyTimeout : copyTimeout)
    }

    /// The file is kept: the web app now has `safetyTimeout` to put the reader up.
    func fileKept() {
        dispatchPrecondition(condition: .onQueue(.main))
        guard isShowing else { return }
        scheduleTimeout(safetyTimeout)
    }

    /// The reader replaces the cover in place, so both use the same appearance.
    func follow(_ style: UIUserInterfaceStyle) {
        coverView?.overrideUserInterfaceStyle = style
    }

    func hide() {
        dispatchPrecondition(condition: .onQueue(.main))
        generation += 1
        timeout?.cancel()
        timeout = nil
        coverView?.removeFromSuperview()
        coverView = nil
    }

    private func scheduleTimeout(_ delay: TimeInterval) {
        timeout?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.hide() }
        timeout = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }
}

/// The app's own Light, Dark or System setting (Settings → Appearance). The native reader and
/// the Open-In cover follow it, like the rest of the app, instead of only the iPhone's setting.
enum PdfChefAppearance {
    private static let defaultsKey = "com.dhananjaytech.pdfchef.appearance"
    /// The web app keeps the setting in localStorage under `theme` (hooks/useAppearance.tsx).
    static let readScript = "(function(){try{return localStorage.getItem('theme')}catch(e){return null}})()"

    static var style: UIUserInterfaceStyle {
        style(for: UserDefaults.standard.string(forKey: defaultsKey))
    }

    static func style(for theme: String?) -> UIUserInterfaceStyle {
        switch theme {
        case "light": return .light
        case "dark": return .dark
        default: return .unspecified
        }
    }

    /// Reads the setting from the web app and remembers it for the next cold open, when the
    /// cover goes up before the web app runs. Without a web view it keeps the last one.
    static func refresh(from webView: WKWebView?, then done: @escaping (UIUserInterfaceStyle) -> Void = { _ in }) {
        dispatchPrecondition(condition: .onQueue(.main))
        guard let webView else { done(style); return }
        webView.evaluateJavaScript(readScript) { value, error in
            if error == nil {
                let theme = value as? String
                UserDefaults.standard.set(["light", "dark"].contains(theme ?? "") ? theme : "system", forKey: defaultsKey)
            }
            done(style)
        }
    }
}
