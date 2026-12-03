import UIKit
import Capacitor
import WebKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let documentInbox = PdfChefDocumentInbox()
    private var inboxFailure: PdfChefDocumentInbox.Failure?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        documentInbox.failureHandler = { [weak self] failure in
            PdfChefOpenInCover.shared.hide()
            self?.inboxFailure = failure
            self?.showInboxFailure()
        }

        // Persist cold Open-In bytes and queue entries before JavaScript can make
        // its first pending-import request. This intentionally precedes the bridge.
        var openedDocument = false
        for context in connectionOptions.urlContexts where documentInbox.acceptSynchronously(url: context.url) {
            openedDocument = true
        }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = PdfChefBridgeViewController()
        window?.makeKeyAndVisible()
        // The reader comes first: Home must not show while the web app starts.
        if openedDocument { PdfChefOpenInCover.shared.show(in: window, fileKept: true) }

        // Capacitor's URL proxy republishes raw URLs to JavaScript. Document-provider
        // file URLs stay inside the native inbox; non-document launches still use it.
        if !connectionOptions.urlContexts.contains(where: { $0.url.isFileURL }) {
            SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        // Cover the screen left open before the file is even copied, so it never shows
        // before the reader. A file that fails to open removes the cover with its alert.
        // A reader or sheet already open stays visible: the new file waits for it to close.
        if window?.rootViewController?.presentedViewController == nil,
           URLContexts.contains(where: { PdfChefOpenInCover.covers($0.url) }) {
            PdfChefOpenInCover.shared.show(in: window)
        }
        for context in URLContexts {
            documentInbox.accept(url: context.url)
        }
        let nonDocumentContexts = Set(URLContexts.filter { !$0.url.isFileURL })
        if !nonDocumentContexts.isEmpty {
            SceneDelegateProxy.shared.scene(scene, openURLContexts: nonDocumentContexts)
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        // The next PDF from another app may open cold, before the web app can say which
        // appearance the person chose in Settings.
        PdfChefAppearance.refresh(from: (window?.rootViewController as? CAPBridgeViewController)?.bridge?.webView)
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        showInboxFailure()
        PdfChefAppUpdate.shared.sceneDidBecomeActive(window)
    }

    /// Says why a file from another app did not open, over whatever is on screen.
    private func showInboxFailure() {
        guard let failure = inboxFailure,
              window?.windowScene?.activationState == .foregroundActive,
              var top = window?.rootViewController else { return }
        while let presented = top.presentedViewController, !presented.isBeingDismissed { top = presented }
        inboxFailure = nil
        let alert = UIAlertController(title: localized("Couldn’t open file"), message: failure.message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: localized("OK"), style: .default))
        top.present(alert, animated: !UIAccessibility.isReduceMotionEnabled)
    }
}
