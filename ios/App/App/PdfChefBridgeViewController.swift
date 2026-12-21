import Capacitor
import WebKit

final class PdfChefBridgeViewController: CAPBridgeViewController {
    private var navigationDelegateProxy: PdfChefNavigationDelegateProxy?

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(PdfChefDocumentsPlugin())
        bridge?.registerPluginInstance(PdfChefPurchasesPlugin())
        if let webView, let original = webView.navigationDelegate, let serverURL = bridge?.config.serverURL {
            let proxy = PdfChefNavigationDelegateProxy(original: original, serverURL: serverURL)
            navigationDelegateProxy = proxy
            webView.navigationDelegate = proxy
        }
    }
}

/// The fragment added to the screen reopened after the web content process died, so the page
/// can say so once. Mirrored in services/rendererRecovery.ts.
enum PdfChefRendererRecovery {
    static let fragment = "renderer-restarted"
    /// A second crash this soon after the last reload opens Home instead of the same screen,
    /// as Android does, so a screen that keeps crashing cannot loop. Mirrors
    /// PdfChefWebViewPolicy.RENDERER_RECOVERY_COOLDOWN_MILLIS.
    static let cooldown: TimeInterval = 30

    /// The screen to load after the web content process died: the same screen, or Home when
    /// the previous reload was less than `cooldown` ago (times from a monotonic clock).
    static func reloadURL(for url: URL?, serverURL: URL, previousReload: TimeInterval?, now: TimeInterval) -> URL? {
        if let previousReload, now - previousReload < cooldown {
            return recoveryURL(for: URL(string: "/", relativeTo: serverURL)?.absoluteURL, serverURL: serverURL)
        }
        return recoveryURL(for: url, serverURL: serverURL)
    }

    /// The same packaged route carrying the recovery fragment, or nil for any other URL.
    static func recoveryURL(for url: URL?, serverURL: URL) -> URL? {
        guard let url, url.scheme == serverURL.scheme, url.host == serverURL.host,
              var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        components.fragment = fragment
        return components.url
    }
}

/// Capacitor's own navigation delegate does the work; this only adds the recovery fragment
/// after it reloads a page whose web content process died.
private final class PdfChefNavigationDelegateProxy: NSObject, WKNavigationDelegate {
    private let original: WKNavigationDelegate
    private let serverURL: URL
    private var lastReload: TimeInterval?

    init(original: WKNavigationDelegate, serverURL: URL) {
        self.original = original
        self.serverURL = serverURL
    }

    override func responds(to aSelector: Selector!) -> Bool {
        super.responds(to: aSelector) || original.responds(to: aSelector)
    }

    override func forwardingTarget(for aSelector: Selector!) -> Any? {
        original.responds(to: aSelector) ? original : super.forwardingTarget(for: aSelector)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let now = ProcessInfo.processInfo.systemUptime
        let recoveryURL = PdfChefRendererRecovery.reloadURL(
            for: webView.url, serverURL: serverURL, previousReload: lastReload, now: now
        )
        lastReload = now
        // The dead page can never finish or abort its writes; free them before the new page starts.
        (try? PdfChefDocumentStore.sharedResult.get())?.abortWebWrites()
        // Capacitor resets the bridge and reloads; the same screen (or Home) then loads with the fragment.
        original.webViewWebContentProcessDidTerminate?(webView)
        if let recoveryURL { webView.load(URLRequest(url: recoveryURL)) }
    }
}
