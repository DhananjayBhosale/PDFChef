import XCTest
@testable import App

final class PdfChefOpenInCoverTests: XCTestCase {
    func testCoversPDFsOpenedFromAnotherApp() {
        XCTAssertTrue(PdfChefOpenInCover.covers(URL(fileURLWithPath: "/tmp/Inbox/report.pdf")))
        XCTAssertTrue(PdfChefOpenInCover.covers(URL(fileURLWithPath: "/tmp/File Provider Storage/QA/Scan 2.PDF")))
    }

    func testLeavesOtherOpensUncovered() {
        // A non-PDF file gets its "PDF Chef opens PDF files only" alert over the current screen.
        XCTAssertFalse(PdfChefOpenInCover.covers(URL(fileURLWithPath: "/tmp/Inbox/photo.jpg")))
        XCTAssertFalse(PdfChefOpenInCover.covers(URL(fileURLWithPath: "/tmp/Inbox/no-extension")))
        // Links and app URLs are not documents.
        XCTAssertFalse(PdfChefOpenInCover.covers(URL(string: "https://example.com/file.pdf")!))
        XCTAssertFalse(PdfChefOpenInCover.covers(URL(string: "pdfchef://open/file.pdf")!))
    }

    @MainActor
    func testShowAndHideLeaveNoCoverBehind() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 640))
        let cover = PdfChefOpenInCover()
        cover.show(in: window)
        XCTAssertTrue(cover.isShowing)
        cover.show(in: window)
        XCTAssertEqual(window.subviews.count, 1, "A second open must not stack a second cover")
        cover.hide()
        XCTAssertFalse(cover.isShowing)
        XCTAssertTrue(window.subviews.isEmpty)
    }

    @MainActor
    func testWarmCoverWaitsForTheCopyThenKeepsTheSafetyLimit() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 640))
        let cover = PdfChefOpenInCover(safetyTimeout: 0.1, copyTimeout: 30)
        cover.show(in: window)
        // A slow provider copy: the safety limit has not started yet.
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        XCTAssertTrue(cover.isShowing)

        NotificationCenter.default.post(name: .pdfChefPendingImportReady, object: nil)
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        XCTAssertFalse(cover.isShowing, "Once the file is kept the cover lifts after the safety limit")
    }

    @MainActor
    func testColdCoverStartsTheSafetyLimitAtOnce() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 640))
        let cover = PdfChefOpenInCover(safetyTimeout: 0.1, copyTimeout: 30)
        cover.show(in: window, fileKept: true)
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        XCTAssertFalse(cover.isShowing)
    }

    @MainActor
    func testCoverFollowsTheAppearanceTheReaderUses() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 640))
        let cover = PdfChefOpenInCover()
        cover.show(in: window)
        cover.follow(.dark)
        XCTAssertEqual(window.subviews.first?.overrideUserInterfaceStyle, .dark)
        cover.hide()
    }

    func testAppearanceSettingMapsToTheReaderStyle() {
        XCTAssertEqual(PdfChefAppearance.style(for: "light"), .light)
        XCTAssertEqual(PdfChefAppearance.style(for: "dark"), .dark)
        XCTAssertEqual(PdfChefAppearance.style(for: "system"), .unspecified)
        XCTAssertEqual(PdfChefAppearance.style(for: nil), .unspecified)
        XCTAssertEqual(PdfChefAppearance.style(for: "sepia"), .unspecified)
        // The key the web app saves its setting under (hooks/useAppearance.tsx THEME_KEY).
        XCTAssertTrue(PdfChefAppearance.readScript.contains("localStorage.getItem('theme')"))
    }
}
