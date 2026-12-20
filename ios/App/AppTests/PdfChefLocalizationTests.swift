import XCTest
@testable import App

final class PdfChefLocalizationTests: XCTestCase {
    private var savedLanguage: String?

    override func setUp() {
        savedLanguage = UserDefaults.standard.string(forKey: "PdfChefLanguage")
    }

    override func tearDown() {
        PdfChefLocalization.setLanguage(savedLanguage ?? "system")
    }

    func testSystemClearsTheChosenLanguageSoNativeScreensFollowThePhone() {
        PdfChefLocalization.setLanguage("de-DE")
        PdfChefLocalization.setLanguage("system")

        XCTAssertNil(UserDefaults.standard.string(forKey: "PdfChefLanguage"))
        XCTAssertEqual(PdfChefLocalization.layoutDirection, .unspecified)
        XCTAssertEqual(localized("Close"), Bundle.main.localizedString(forKey: "Close", value: "Close", table: nil))
    }

    func testAppLocalesPickTheirOwnTranslationOrTheirLanguage() {
        let folder = { (language: String?) in PdfChefLocalization.bundle(for: language).bundleURL.lastPathComponent }

        XCTAssertEqual(folder("fr-FR"), "fr.lproj")
        XCTAssertEqual(folder("fr-CA"), "fr-CA.lproj")
        XCTAssertEqual(folder("es-ES"), "es.lproj")
        XCTAssertEqual(folder("es-419"), "es-419.lproj")
        XCTAssertEqual(folder("zh-Hant"), "zh-Hant.lproj")
        XCTAssertEqual(folder("pt-BR"), "pt-BR.lproj")
        XCTAssertEqual(folder("en-US"), "en.lproj")
        XCTAssertEqual(PdfChefLocalization.bundle(for: "xx-YY"), Bundle.main)
        XCTAssertEqual(PdfChefLocalization.bundle(for: nil), Bundle.main)
    }

    func testNativeTextFollowsTheLanguageChosenInTheApp() {
        PdfChefLocalization.setLanguage("de-DE")
        XCTAssertEqual(localized("Close"), "Schließen")
        XCTAssertEqual(localized("Page %lld of %lld", 2, 9), "Seite 2 von 9")

        // An empty file asks for another PDF, not for the same file again.
        XCTAssertEqual(PdfChefDocumentInbox.Failure.empty.message, "Diese Datei ist leer. Wählen Sie eine andere PDF-Datei.")

        PdfChefLocalization.setLanguage("en-US")
        XCTAssertEqual(localized("Close"), "Close")
        XCTAssertEqual(PdfChefDocumentInbox.Failure.empty.message, "This file is empty. Choose another PDF.")
        XCTAssertEqual(localized("%lld matches", 1), "1 match")
        XCTAssertEqual(localized("%lld matches", 4), "4 matches")
    }

    func testArabicChosenInTheAppLaysNativeScreensOutRightToLeft() {
        XCTAssertEqual(PdfChefLocalization.layoutDirection(for: "ar"), .rightToLeft)
        XCTAssertEqual(PdfChefLocalization.layoutDirection(for: "en-US"), .leftToRight)
        XCTAssertEqual(PdfChefLocalization.layoutDirection(for: "zh-Hant"), .leftToRight)
        XCTAssertEqual(PdfChefLocalization.layoutDirection(for: nil), .unspecified)

        PdfChefLocalization.setLanguage("ar")
        XCTAssertEqual(PdfChefLocalization.layoutDirection, .rightToLeft)
        PdfChefLocalization.setLanguage("de-DE")
        XCTAssertEqual(PdfChefLocalization.layoutDirection, .leftToRight)
    }

    func testEveryReaderToolHasATranslationInEveryLanguage() {
        let languages = ["ar", "da", "de", "es", "es-419", "fr", "fr-CA", "hi", "id", "it", "ja", "ko", "nl", "pl",
                         "pt-BR", "pt-PT", "ru", "sv", "tr", "zh-Hans", "zh-Hant"]
        XCTAssertEqual(Set(PdfChefReaderViewController.tools.map(\.path)).count, 28)
        for language in languages {
            let bundle = PdfChefLocalization.bundle(for: language)
            XCTAssertEqual(bundle.bundleURL.lastPathComponent, "\(language).lproj")
            for tool in PdfChefReaderViewController.tools {
                XCTAssertNotEqual(bundle.localizedString(forKey: tool.title, value: "\u{1}", table: nil), "\u{1}", "\(language): \(tool.title)")
            }
        }
    }

    func testPluralsUseTheLanguagesOwnForms() {
        PdfChefLocalization.setLanguage("pl-PL")

        XCTAssertEqual(localized("%lld matches", 1), "1 wynik")
        XCTAssertEqual(localized("%lld matches", 2), "2 wyniki")
        XCTAssertEqual(localized("%lld matches", 5), "5 wyników")
    }
}
