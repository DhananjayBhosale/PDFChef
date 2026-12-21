import CoreGraphics
import Foundation
import PDFKit
import XCTest
@testable import App

final class PdfChefSignatureVerifierTests: XCTestCase {
    func testRealGSTNetworkCMSKeepsFiveVerificationStatesSeparate() async throws {
        let cms = try XCTUnwrap(Data(base64Encoded: Self.realFixtureCMS))
        let digest = try XCTUnwrap(Data(hex: "2446237d77be93ad786752b4844ec0b9bb9dcb96"))
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-09-09T00:00:00Z"))

        let report = await fixtureReport(
            cmsData: cms,
            signedContentDigest: digest,
            now: now
        )

        XCTAssertEqual(report.signerName, "DS GOODS AND SERVICES TAX NETWORK 07")
        XCTAssertEqual(report.integrity.status, .valid)
        XCTAssertEqual(report.trust.status, .indeterminate)
        XCTAssertEqual(report.certificateValidity.status, .expired)
        XCTAssertEqual(report.revocation.status, .offline)
        XCTAssertEqual(report.timestampAndLTV.status, .notPresent)
        XCTAssertEqual(report.warnings, ["This signature uses legacy SHA-1 digesting."])
        XCTAssertTrue(report.usesWeakAlgorithm)
    }

    func testChangedSignedDigestFailsClosedBeforeTrustClaims() async throws {
        let cms = try XCTUnwrap(Data(base64Encoded: Self.realFixtureCMS))
        let report = await fixtureReport(
            cmsData: cms,
            signedContentDigest: Data(repeating: 0, count: 20),
            now: Date()
        )

        XCTAssertEqual(report.integrity.status, .invalid)
        XCTAssertEqual(report.trust.status, .indeterminate)
        XCTAssertEqual(report.certificateValidity.status, .indeterminate)
        XCTAssertEqual(report.revocation.status, .indeterminate)
        XCTAssertEqual(report.timestampAndLTV.status, .indeterminate)
    }

    func testTrailingUnsignedDataIsNotReportedAsValidIntegrity() async throws {
        let cms = try XCTUnwrap(Data(base64Encoded: Self.realFixtureCMS))
        let digest = try XCTUnwrap(Data(hex: "2446237d77be93ad786752b4844ec0b9bb9dcb96"))

        let report = await fixtureReport(
            cmsData: cms,
            signedContentDigest: digest,
            now: Date(),
            coversWholeDocument: false
        )

        XCTAssertEqual(report.integrity.status, .indeterminate)
        XCTAssertTrue(report.warnings.contains("Unsigned changes follow the signed document revision."))
    }

    func testOverlappingByteRangeFailsValidation() {
        let verifier = PdfChefSignatureVerifier()

        XCTAssertFalse(verifier.acceptsByteRangeFixture([0, 40, 20, 10], documentSize: 100))
        XCTAssertFalse(verifier.acceptsByteRangeFixture([1, 10, 20, 10], documentSize: 100))
        XCTAssertFalse(verifier.acceptsByteRangeFixture([0, 10, 90, 20], documentSize: 100))
        XCTAssertTrue(verifier.acceptsByteRangeFixture([0, 40, 60, 40], documentSize: 100))
    }

    func testUnreadableMalformedPDFFailsClosed() async throws {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("PdfChefSignatureMalformed-\(UUID().uuidString).pdf")
        defer { try? FileManager.default.removeItem(at: url) }
        try Data("%PDF-1.7\n/ByteRange [0 40 20 10]\n/SubFilter /adbe.pkcs7.sha1\n/Contents <00>\n%%EOF".utf8)
            .write(to: url, options: .atomic)

        let reports = await PdfChefSignatureVerifier().verifyDocument(at: url)

        XCTAssertEqual(reports.count, 1)
        XCTAssertEqual(reports.first?.integrity.status, .invalid)
        XCTAssertEqual(reports.first?.integrity.detail, "The signature structure is malformed.")
        XCTAssertEqual(reports.first?.trust.status, .indeterminate)
    }

    func testProtectedPDFRequiresExactTransientPassword() async throws {
        let password = "local-only-password"
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("PdfChefSignatureProtected-\(UUID().uuidString).pdf")
        defer { try? FileManager.default.removeItem(at: url) }

        let data = NSMutableData()
        guard let consumer = CGDataConsumer(data: data as CFMutableData) else {
            return XCTFail("Could not create a PDF data consumer")
        }
        var mediaBox = CGRect(x: 0, y: 0, width: 100, height: 100)
        let options = [
            kCGPDFContextUserPassword as String: password,
            kCGPDFContextOwnerPassword as String: "owner-password",
        ] as CFDictionary
        guard let context = CGContext(consumer: consumer, mediaBox: &mediaBox, options) else {
            return XCTFail("Could not create a protected PDF")
        }
        context.beginPDFPage(nil)
        context.endPDFPage()
        context.closePDF()
        try (data as Data).write(to: url, options: .atomic)

        let missing = await PdfChefSignatureVerifier().verifyDocument(at: url)
        XCTAssertEqual(missing.first?.integrity.detail, "The PDF password is required or incorrect.")
        let wrong = await PdfChefSignatureVerifier().verifyDocument(at: url, password: "wrong")
        XCTAssertEqual(wrong.first?.integrity.detail, "The PDF password is required or incorrect.")
        let unlocked = await PdfChefSignatureVerifier().verifyDocument(at: url, password: password)
        XCTAssertTrue(unlocked.isEmpty)
        XCTAssertNil((data as Data).range(of: Data(password.utf8)))
    }

    // Synthetic e-Aadhaar-shaped fixtures from scripts/generate-signature-fixtures.mjs.
    private static let fixturePassword = "fixture-user"
    private static let fixtureNow = ISO8601DateFormatter().date(from: "2027-01-01T00:00:00Z")!

    func testEncryptedDetachedSignatureVerifiesAgainstBundledRoot() async throws {
        let verifier = PdfChefSignatureVerifier(additionalAnchors: [try Self.fixtureRoot()])

        let reports = await verifier.verifyDocument(
            at: try Self.fixtureURL("detached-sha256-rc4"),
            password: Self.fixturePassword,
            now: Self.fixtureNow
        )

        XCTAssertEqual(reports.count, 1)
        let report = try XCTUnwrap(reports.first)
        XCTAssertEqual(report.signerName, "DS PDF Chef Test Signer 01")
        XCTAssertEqual(report.integrity.status, .valid)
        XCTAssertEqual(report.integrity.detail, "The signed byte range matches the complete document.")
        XCTAssertEqual(report.trust.status, .trusted)
        XCTAssertEqual(report.trust.detail, "The signer certificate chains to a root bundled with PDF Chef.")
        XCTAssertEqual(report.certificateValidity.status, .valid)
        XCTAssertEqual(report.revocation.status, .offline)
        XCTAssertEqual(report.warnings, [])
    }

    func testEmbeddedRootIsNotTrustedWithoutAnAnchor() async throws {
        let reports = await PdfChefSignatureVerifier().verifyDocument(
            at: try Self.fixtureURL("detached-sha256-rc4"),
            password: Self.fixturePassword,
            now: Self.fixtureNow
        )

        XCTAssertEqual(reports.first?.integrity.status, .valid)
        XCTAssertEqual(reports.first?.trust.status, .indeterminate)
    }

    func testEncryptedDetachedSignatureNeedsThePassword() async throws {
        let reports = await PdfChefSignatureVerifier().verifyDocument(at: try Self.fixtureURL("detached-sha256-rc4"))

        XCTAssertEqual(reports.first?.integrity.detail, "The PDF password is required or incorrect.")
    }

    func testCAdESDetachedSignatureVerifies() async throws {
        let verifier = PdfChefSignatureVerifier(additionalAnchors: [try Self.fixtureRoot()])

        let reports = await verifier.verifyDocument(at: try Self.fixtureURL("cades-sha256-plain"), now: Self.fixtureNow)

        XCTAssertEqual(reports.first?.integrity.status, .valid)
        XCTAssertEqual(reports.first?.trust.status, .trusted)
        XCTAssertEqual(reports.first?.warnings, [])
    }

    func testChangedSignedByteFailsDetachedVerification() async throws {
        var document = try Data(contentsOf: try Self.fixtureURL("cades-sha256-plain"))
        let drawing = try XCTUnwrap(document.range(of: Data("0.1 0.4 0.8 rg".utf8)))
        document[drawing.lowerBound + 2] = UInt8(ascii: "9")
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("PdfChefSignatureChanged-\(UUID().uuidString).pdf")
        defer { try? FileManager.default.removeItem(at: url) }
        try document.write(to: url, options: .atomic)

        let reports = await PdfChefSignatureVerifier(additionalAnchors: [try Self.fixtureRoot()])
            .verifyDocument(at: url, now: Self.fixtureNow)

        XCTAssertEqual(reports.first?.integrity.status, .invalid)
        XCTAssertEqual(reports.first?.trust.status, .indeterminate)
    }

    func testEncryptedShadowGapIsNotTheSignature() async throws {
        // The gap holds a CMS that verifies over the signed ranges, but the signature
        // dictionary's own /Contents is elsewhere, so the gap could be visible content.
        let reports = await PdfChefSignatureVerifier(additionalAnchors: [try Self.fixtureRoot()]).verifyDocument(
            at: try Self.fixtureURL("shadow-gap-rc4"),
            password: Self.fixturePassword,
            now: Self.fixtureNow
        )

        XCTAssertEqual(reports.count, 1)
        XCTAssertEqual(reports.first?.integrity.status, .invalid)
        XCTAssertEqual(reports.first?.integrity.detail, "The signature container does not match the signed byte range.")
        XCTAssertEqual(reports.first?.trust.status, .indeterminate)
    }

    func testShadowGapBehindAnUnsignedUpdateIsRejected() async throws {
        // An unsigned update gives the dictionary a /Contents equal to the excluded string,
        // but the signed revision's dictionary never held it.
        let reports = await PdfChefSignatureVerifier(additionalAnchors: [try Self.fixtureRoot()])
            .verifyDocument(at: try Self.fixtureURL("shadow-update-plain"), now: Self.fixtureNow)

        XCTAssertEqual(reports.first?.integrity.status, .invalid)
        XCTAssertEqual(reports.first?.trust.status, .indeterminate)
    }

    func testLongTermValidationDataIsReportedAsPresentButUnchecked() async throws {
        let cms = try XCTUnwrap(Data(base64Encoded: Self.realFixtureCMS))
        let digest = try XCTUnwrap(Data(hex: "2446237d77be93ad786752b4844ec0b9bb9dcb96"))
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-09-09T00:00:00Z"))

        let report = await fixtureReport(cmsData: cms, signedContentDigest: digest, now: now, hasDSS: true)

        XCTAssertEqual(report.timestampAndLTV.status, .unsupported)
    }

    func testUnsignedGapBeyondContentsIsRejected() async throws {
        // The CMS is genuine, but the gap also leaves the dictionary's /M entry unsigned.
        let reports = await PdfChefSignatureVerifier(additionalAnchors: [try Self.fixtureRoot()])
            .verifyDocument(at: try Self.fixtureURL("wide-gap-plain"), now: Self.fixtureNow)

        XCTAssertEqual(reports.first?.integrity.status, .invalid)
        XCTAssertEqual(reports.first?.trust.status, .indeterminate)
    }

    func testIndirectContentsBehindACommentIsRejected() async throws {
        // `/Contents 7 0 R` points at a string preceded by `% /Contents`, which only looks like
        // the key. The PDF format requires the signature value to be direct.
        let reports = await PdfChefSignatureVerifier(additionalAnchors: [try Self.fixtureRoot()])
            .verifyDocument(at: try Self.fixtureURL("indirect-comment-plain"), now: Self.fixtureNow)

        XCTAssertEqual(reports.first?.integrity.status, .invalid)
        XCTAssertEqual(reports.first?.trust.status, .indeterminate)
    }

    func testBundledCCAIndiaRootMatchesItsPin() throws {
        let anchor = try XCTUnwrap(PdfChefSignatureVerifier.bundledAnchors.first)

        XCTAssertEqual(PdfChefSignatureVerifier.bundledAnchors.count, 1)
        XCTAssertEqual(SecCertificateCopySubjectSummary(anchor) as String?, "CCA India 2022")
    }

    func testVerifiedCopyShowsTheValidLayersAndKeepsThePassword() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("VerifiedCopy-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        let source = try Self.fixtureURL("layered-appearance-rc4")
        let original = try Data(contentsOf: source)

        let copy = try PdfChefVerifiedCopy.create(
            from: source,
            password: Self.fixturePassword,
            displayName: "Aadhaar.pdf",
            checkedAt: Self.fixtureNow,
            in: directory
        )

        XCTAssertEqual(copy.lastPathComponent, "Aadhaar (verified copy).pdf")
        XCTAssertEqual(try Data(contentsOf: source), original, "the signed original is never modified")
        let document = try XCTUnwrap(PDFDocument(url: copy))
        XCTAssertTrue(document.isLocked, "the copy keeps the original's password")
        XCTAssertTrue(document.unlock(withPassword: Self.fixturePassword))
        let page = try XCTUnwrap(document.page(at: 0))
        let text = page.string ?? ""
        XCTAssertTrue(text.contains("Signature valid"))
        XCTAssertTrue(text.contains("Digitally signed by DS PDF Chef"))
        XCTAssertFalse(text.contains("Signature Not Verified"))
        XCTAssertFalse(page.annotations.contains { $0.widgetFieldType == .signature }, "no viewer can repaint its own status")
        XCTAssertGreaterThan(Self.greenPixels(in: page), 40, "the check mark is drawn in the signature box")
        // The note records when the report checked the signature, not when the copy was made.
        let provenance = try XCTUnwrap(
            document.documentAttributes?[PDFDocumentAttribute.subjectAttribute] as? String
        )
        XCTAssertEqual(provenance, PdfChefVerifiedCopy.provenanceNote(checkedAt: Self.fixtureNow))
        XCTAssertTrue(provenance.contains("Revocation was not checked"))
    }

    func testOwnerOnlyProtectedCopyKeepsItsEmptyOpenPassword() throws {
        // An owner-only PDF opens without asking, so the sheet has no password to pass on.
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("VerifiedCopy-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }

        let copy = try PdfChefVerifiedCopy.create(
            from: try Self.fixtureURL("layered-owner-only-rc4"),
            password: nil,
            displayName: "Owner only.pdf",
            checkedAt: Self.fixtureNow,
            in: directory
        )

        let document = try XCTUnwrap(PDFDocument(url: copy))
        XCTAssertTrue(document.isEncrypted, "the copy keeps the original's protection")
        XCTAssertFalse(document.isLocked, "and still opens without a password")
        XCTAssertTrue(document.page(at: 0)?.string?.contains("Signature valid") == true)
    }

    func testAnUnrenderableSignatureBoxOnAMarkedPageStopsTheCopy() throws {
        // The unsigned box's state-keyed appearance cannot be redrawn, and leaving it out
        // would silently drop a box the original shows.
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("VerifiedCopy-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }

        XCTAssertThrowsError(try PdfChefVerifiedCopy.render(
            from: try Self.fixtureURL("layered-state-box-rc4"),
            password: Self.fixturePassword,
            protected: false,
            checkedAt: Self.fixtureNow
        )) { error in
            XCTAssertEqual(error as? PdfChefVerifiedCopyError, .unsupportedSignatureBox)
        }
    }

    func testVerifiedCopyUsesTheCropBoxReadersShow() throws {
        // An unsigned update gives the 200 x 200 page a crop box inset to (10, 90)–(110, 190).
        // The signature box at (20, 100)–(70, 130) is then at (10, 10)–(60, 40) on the visible page.
        var document = try Data(contentsOf: try Self.fixtureURL("layered-appearance-rc4"))
        let text = try XCTUnwrap(String(data: document, encoding: .isoLatin1))
        let previous = try XCTUnwrap(text.components(separatedBy: "startxref\n").last?.split(separator: "\n").first)
        let trailer = try XCTUnwrap(text.range(of: "trailer\n<< ", options: .backwards))
        let trailerBody = try XCTUnwrap(text[trailer.upperBound...].range(of: " >>").map { text[trailer.upperBound..<$0.lowerBound] })
        let pageOffset = document.count
        document.append(Data("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /CropBox [10 90 110 190] /Contents 6 0 R /Annots [4 0 R] >>\nendobj\n".utf8))
        let xrefOffset = document.count
        document.append(Data(String(
            format: "xref\n0 1\n0000000000 65535 f \n3 1\n%010ld 00000 n \ntrailer\n<< %@ /Prev %@ >>\nstartxref\n%ld\n%%%%EOF\n",
            pageOffset, String(trailerBody), String(previous), xrefOffset
        ).utf8))
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("VerifiedCopyCrop-\(UUID().uuidString).pdf")
        defer { try? FileManager.default.removeItem(at: url) }
        try document.write(to: url)

        let copy = try XCTUnwrap(PDFDocument(data: try PdfChefVerifiedCopy.render(
            from: url, password: Self.fixturePassword, protected: false, checkedAt: Self.fixtureNow
        )))

        let page = try XCTUnwrap(copy.page(at: 0))
        XCTAssertEqual(page.bounds(for: .mediaBox), CGRect(x: 0, y: 0, width: 100, height: 100))
        // At 4 pixels per point the box spans columns 40–240.
        XCTAssertGreaterThan(Self.greenPixels(in: page, columns: 40..<240), 40, "the check mark sits in the box")
        XCTAssertEqual(Self.greenPixels(in: page, columns: 260..<400), 0)
    }

    func testVerifiedCopyNeedsAVisibleSignatureBox() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("VerifiedCopy-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }

        XCTAssertThrowsError(try PdfChefVerifiedCopy.create(
            from: try Self.fixtureURL("cades-sha256-plain"),
            password: nil,
            displayName: "Plain.pdf",
            checkedAt: Self.fixtureNow,
            in: directory
        )) { error in
            XCTAssertEqual(error as? PdfChefVerifiedCopyError, .noSignatureBox)
        }
    }

    func testStatusLayerReadsSignatureValid() throws {
        let layer = Data("BT\n1 0 0 1 2 23.3 Tm\n/F1 4.7 Tf\n(Signature Not Verified)Tj\nET\n".utf8)

        let valid = try XCTUnwrap(PdfChefVerifiedCopy.validStatusLayer(from: layer))

        XCTAssertEqual(
            String(data: valid, encoding: .isoLatin1),
            "BT\n0.13 0.5 0.25 rg\n\n1 0 0 1 2 23.3 Tm\n/F1 4.7 Tf\n(Signature valid)Tj\nET\n"
        )
    }

    func testStatusLayerIgnoresCommentsAndRefusesHexStrings() {
        let commented = Data("% BT (comment)Tj\nBT (Signature Not Verified)Tj ET\n".utf8)
        XCTAssertEqual(
            PdfChefVerifiedCopy.validStatusLayer(from: commented).flatMap { String(data: $0, encoding: .isoLatin1) },
            "% BT (comment)Tj\nBT\n0.13 0.5 0.25 rg\n (Signature valid)Tj ET\n"
        )
        XCTAssertNil(PdfChefVerifiedCopy.validStatusLayer(from: Data("BT <5369676e6174757265>Tj ET".utf8)))
    }

    func testOnlyTheVerifiedSignatureBoxIsMarkedOnAnOffsetPage() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("VerifiedCopy-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }

        let copy = try PdfChefVerifiedCopy.create(
            from: try Self.fixtureURL("layered-mixed-offset-rc4"),
            password: Self.fixturePassword,
            displayName: "Mixed.pdf",
            checkedAt: Self.fixtureNow,
            in: directory
        )

        let document = try XCTUnwrap(PDFDocument(url: copy))
        XCTAssertTrue(document.unlock(withPassword: Self.fixturePassword))
        let page = try XCTUnwrap(document.page(at: 0))
        let text = page.string ?? ""
        XCTAssertEqual(text.components(separatedBy: "Signature valid").count - 1, 1, "only the signed box says valid")
        XCTAssertEqual(text.components(separatedBy: "Signature Not Verified").count - 1, 1, "the unsigned box is unchanged")
        // Page space starts at (100, 100): the signed box is on the left half, the unsigned one on the right.
        XCTAssertGreaterThan(Self.greenPixels(in: page, columns: 0..<190), 40)
        XCTAssertEqual(Self.greenPixels(in: page, columns: 210..<400), 0)
    }

    func testAVerifiedBoxThatCannotBeRewrittenStopsTheCopy() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("VerifiedCopy-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }

        XCTAssertThrowsError(try PdfChefVerifiedCopy.create(
            from: try Self.fixtureURL("layered-hex-status-rc4"),
            password: Self.fixturePassword,
            displayName: "Hex.pdf",
            checkedAt: Self.fixtureNow,
            in: directory
        )) { error in
            XCTAssertEqual(error as? PdfChefVerifiedCopyError, .unsupportedSignatureBox)
        }
    }

    func testSharedCopiesKeepOnlyPasswordsBothWritersPreserve() {
        XCTAssertTrue(PdfChefVerifiedCopy.canPreserve(password: "ABCD1234"))
        XCTAssertFalse(PdfChefVerifiedCopy.canPreserve(password: "pässwörd"))
        XCTAssertFalse(PdfChefVerifiedCopy.canPreserve(password: String(repeating: "a", count: 33)))
    }

    func testVerifiedCopyIsOfferedOnlyWhenEveryCheckPasses() async throws {
        let url = try Self.fixtureURL("layered-appearance-rc4")
        let trusted = await PdfChefSignatureVerifier(additionalAnchors: [try Self.fixtureRoot()])
            .verifyDocument(at: url, password: Self.fixturePassword, now: Self.fixtureNow)
        let untrusted = await PdfChefSignatureVerifier()
            .verifyDocument(at: url, password: Self.fixturePassword, now: Self.fixtureNow)

        XCTAssertTrue(PdfChefSignatureReportViewController.isFullyVerified(trusted))
        XCTAssertFalse(PdfChefSignatureReportViewController.isFullyVerified(untrusted))
        XCTAssertFalse(PdfChefSignatureReportViewController.isFullyVerified([]))
    }

    // MARK: Certificate purpose, RFC 3161 timestamps and container encoding.
    // Fixtures from ios/App/AppTests/generate-signature-cms-fixtures.mjs (throwaway keys).

    private static let cmsDigest = Data(hex: "32147871d49463c348f7c2bfc2ae4400345c0296")!
    private static let afterTimestamp = ISO8601DateFormatter().date(from: "2028-01-01T00:00:00Z")!
    private static let beforeTimestamp = ISO8601DateFormatter().date(from: "2026-06-01T00:00:00Z")!

    private func cmsReport(_ base64: String, now: Date, trustingTestRoot: Bool = true) async throws -> PdfChefSignatureReport {
        let anchors = trustingTestRoot
            ? [try XCTUnwrap(SecCertificateCreateWithData(nil, try XCTUnwrap(Data(base64Encoded: Self.cmsRoot)) as CFData))]
            : []
        return await fixtureReport(
            cmsData: try XCTUnwrap(Data(base64Encoded: base64)),
            signedContentDigest: Self.cmsDigest,
            now: now,
            anchors: anchors
        )
    }

    func testATLSServerCertificateIsNotTrustedToSignDocuments() async throws {
        let report = try await cmsReport(Self.cmsTLSOnly, now: Self.beforeTimestamp)

        XCTAssertEqual(report.integrity.status, .valid)
        XCTAssertEqual(report.certificateValidity.status, .valid)
        XCTAssertEqual(report.trust.status, .untrusted)
        XCTAssertEqual(report.trust.detail, "The signer certificate is not issued for signing documents.")
        XCTAssertFalse(PdfChefSignatureReportViewController.isFullyVerified([report]))
    }

    func testAKeyUsageWithoutSigningIsNotTrusted() async throws {
        let report = try await cmsReport(Self.cmsEncipherOnly, now: Self.beforeTimestamp)

        XCTAssertEqual(report.trust.status, .untrusted)
    }

    func testADocumentSigningCertificateIsTrusted() async throws {
        // Its timestamp does not match, so it is checked as of now, while the certificate is valid.
        let report = try await cmsReport(Self.cmsWrongImprint, now: ISO8601DateFormatter().date(from: "2026-12-31T00:00:00Z")!)

        XCTAssertEqual(report.trust.status, .trusted)
        XCTAssertEqual(report.certificateValidity.status, .valid)
        XCTAssertEqual(report.certificateValidity.detail, "The signer certificate is valid at this device’s current time.")
    }

    func testATrustedTimestampChecksTheCertificatesAtItsTime() async throws {
        let report = try await cmsReport(Self.cmsTimestamped, now: Self.afterTimestamp)

        XCTAssertEqual(report.timestampAndLTV.status, .valid)
        let time = try XCTUnwrap(report.timestampAndLTV.date)
        XCTAssertGreaterThan(time, ISO8601DateFormatter().date(from: "2026-12-01T00:00:00Z")!)
        XCTAssertLessThan(time, ISO8601DateFormatter().date(from: "2027-01-01T00:00:00Z")!)
        XCTAssertEqual(report.certificateValidity.status, .valid, "expired now, valid when stamped")
        XCTAssertEqual(report.certificateValidity.detail, "The signer certificate was valid at the time of the trusted timestamp.")
        XCTAssertEqual(report.trust.status, .trusted)
    }

    func testATimestampOverOtherDataIsNotUsed() async throws {
        let report = try await cmsReport(Self.cmsWrongImprint, now: Self.afterTimestamp)

        XCTAssertEqual(report.timestampAndLTV.status, .invalid)
        XCTAssertEqual(report.certificateValidity.status, .expired)
        XCTAssertEqual(report.trust.status, .indeterminate)
    }

    func testATimestampFromAnUntrustedAuthorityIsNotUsed() async throws {
        let report = try await cmsReport(Self.cmsTimestamped, now: Self.afterTimestamp, trustingTestRoot: false)

        XCTAssertEqual(report.timestampAndLTV.status, .invalid)
        XCTAssertEqual(report.certificateValidity.status, .expired)
    }

    func testATimestampAuthorityIsTrustedAsOfTheTimeItStamped() async throws {
        // Its certificate ended on 1 Jan 2027, after it stamped; Android judges it at that time too.
        let report = try await cmsReport(Self.cmsTimestampedByExpiredTSA, now: Self.afterTimestamp)

        XCTAssertEqual(report.timestampAndLTV.status, .valid)
        XCTAssertEqual(report.certificateValidity.status, .valid)
        XCTAssertEqual(report.trust.status, .trusted)
    }

    func testAnMD5SignatureIsFlaggedAndNeverGetsTheVerifiedCopy() async throws {
        let report = await fixtureReport(
            cmsData: try XCTUnwrap(Data(base64Encoded: Self.cmsMD5)),
            signedContentDigest: Self.cmsDigest,
            now: Self.beforeTimestamp,
            subfilter: "adbe.pkcs7.detached",
            anchors: [try XCTUnwrap(SecCertificateCreateWithData(nil, try XCTUnwrap(Data(base64Encoded: Self.cmsRoot)) as CFData))]
        )

        XCTAssertTrue(report.usesWeakAlgorithm)
        XCTAssertEqual(report.warnings, ["This signature uses an outdated algorithm that can be forged."])
        XCTAssertFalse(PdfChefSignatureReportViewController.isFullyVerified([report]))
    }

    func testOnlyAppleRootsAndTheAppsAnchorsAreTrusted() {
        // A root the person trusted in Settings gives .proceed; Android also ignores user roots.
        XCTAssertTrue(PdfChefSignatureVerifier.isAnchoredBySystemOrApp(.unspecified))
        XCTAssertFalse(PdfChefSignatureVerifier.isAnchoredBySystemOrApp(.proceed))
        XCTAssertFalse(PdfChefSignatureVerifier.isAnchoredBySystemOrApp(.recoverableTrustFailure))
    }

    func testMD2MD4MD5AndSHA1AreWeakAndSHA256IsNot() {
        let weak = PdfChefSignatureVerifier.weakAlgorithmOIDs
        // The same OIDs as Android's PdfSignatureVerifierContractTest.
        for oid in ["1.2.840.113549.2.2", "1.2.840.113549.2.4", "1.2.840.113549.2.5", "1.3.14.3.2.26",
                    "1.2.840.113549.1.1.4", "1.2.840.113549.1.1.5", "1.2.840.10040.4.3", "1.2.840.10045.4.1"] {
            XCTAssertTrue(weak.contains(oid), oid)
        }
        for oid in ["2.16.840.1.101.3.4.2.1", "1.2.840.113549.1.1.1", "1.2.840.113549.1.1.11", "1.2.840.10045.4.3.2"] {
            XCTAssertFalse(weak.contains(oid), oid)
        }
    }

    func testATimestampLaterThanNowIsNotUsed() async throws {
        let report = try await cmsReport(Self.cmsTimestamped, now: Self.beforeTimestamp)

        XCTAssertEqual(report.timestampAndLTV.status, .invalid)
    }

    func testWithoutATimestampTheReportSaysCertificatesWereCheckedNow() async throws {
        let report = try await cmsReport(Self.cmsTLSOnly, now: Self.beforeTimestamp)

        XCTAssertEqual(report.timestampAndLTV.status, .notPresent)
        XCTAssertEqual(report.timestampAndLTV.detail, "No trusted timestamp is present, so certificates were checked as of now.")
    }

    func testIndefiniteLengthCMSIsAccepted() async throws {
        var der = try XCTUnwrap(Data(base64Encoded: Self.realFixtureCMS))
        XCTAssertEqual(Array(der.prefix(4)), [0x30, 0x82, 0x08, 0xdb])
        let end = 4 + 0x08db
        der.replaceSubrange(end..<(end + 2), with: [0, 0])
        let ber = Data([0x30, 0x80]) + der.dropFirst(4)
        let digest = try XCTUnwrap(Data(hex: "2446237d77be93ad786752b4844ec0b9bb9dcb96"))
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-09-09T00:00:00Z"))

        let report = await fixtureReport(cmsData: ber, signedContentDigest: digest, now: now)

        XCTAssertEqual(report.integrity.status, .valid)
        XCTAssertEqual(report.signerName, "DS GOODS AND SERVICES TAX NETWORK 07")

        var trailing = ber
        trailing[trailing.count - 1] = 1
        let rejected = await fixtureReport(cmsData: trailing, signedContentDigest: digest, now: now)
        XCTAssertEqual(rejected.integrity.status, .invalid)
        XCTAssertEqual(rejected.integrity.detail, "The signature container is malformed.")
    }

    func testAPDFTooLargeToCheckIsUnsupportedNotInvalid() async throws {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("PdfChefSignatureLarge-\(UUID().uuidString).pdf")
        defer { try? FileManager.default.removeItem(at: url) }
        XCTAssertTrue(FileManager.default.createFile(atPath: url.path, contents: Data("%PDF-1.7\n".utf8)))
        let handle = try FileHandle(forWritingTo: url)
        try handle.truncate(atOffset: UInt64(PdfChefSignatureVerifier.maximumFileSizeBytes + 1))
        try handle.close()

        let reports = await PdfChefSignatureVerifier().verifyDocument(at: url)

        XCTAssertEqual(reports.first?.integrity.status, .unsupported)
        XCTAssertEqual(reports.first?.integrity.detail, "This PDF is too large to check its signatures on this device.")
    }

    func testAWeakAlgorithmNeverGetsTheVerifiedCopy() {
        let pass = { (status: PdfChefSignatureStatus) in PdfChefSignatureCheck(status: status, detail: "") }
        let report = { (weak: Bool) in
            PdfChefSignatureReport(
                signerName: nil,
                integrity: pass(.valid),
                trust: pass(.trusted),
                certificateValidity: pass(.valid),
                revocation: pass(.offline),
                timestampAndLTV: pass(.notPresent),
                warnings: weak ? ["This signature uses legacy SHA-1 digesting."] : [],
                usesWeakAlgorithm: weak
            )
        }

        XCTAssertTrue(PdfChefSignatureReportViewController.isFullyVerified([report(false)]))
        XCTAssertFalse(PdfChefSignatureReportViewController.isFullyVerified([report(true)]))
    }

    func testReportTextFollowsTheAppLanguage() {
        let saved = UserDefaults.standard.string(forKey: "PdfChefLanguage")
        defer { PdfChefLocalization.setLanguage(saved ?? "system") }
        PdfChefLocalization.setLanguage("de-DE")

        for detail in [
            "The signer certificate has expired.",
            "The signer certificate is not issued for signing documents.",
            "No trusted timestamp is present, so certificates were checked as of now.",
            "This PDF is too large to check its signatures on this device.",
        ] {
            XCTAssertNotEqual(PdfChefSignatureCheck(status: .valid, detail: detail).localizedDetail, detail)
        }
        let stamped = PdfChefSignatureCheck(
            status: .valid,
            detail: "A trusted timestamp dated %@ was verified. Certificates were checked at that time.",
            date: Self.afterTimestamp
        ).localizedDetail
        XCTAssertFalse(stamped.contains("%@"))
        XCTAssertTrue(stamped.contains("2028"), stamped)
        XCTAssertFalse(stamped.contains("trusted timestamp"), stamped)
    }

    private static let cmsRoot = "MIIBhjCCASygAwIBAgIUMabNW1A8yRxKOMnXup6BkDZwHYowCgYIKoZIzj0EAwIwITEfMB0GA1UEAwwWUERGIENoZWYgQ01TIFRlc3QgUm9vdDAeFw0yNjAxMDEwMDAwMDBaFw00NjAxMDEwMDAwMDBaMCExHzAdBgNVBAMMFlBERiBDaGVmIENNUyBUZXN0IFJvb3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAARRgLZOA5zoA8OreDdEvHb1+kFtmryVF0WDhGg2a5NA/aWMcNp4tb7SlSyYMCUuYNNygkEOVIF/P+XGuwUXSDdqo0IwQDAPBgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBBjAdBgNVHQ4EFgQUXSHvr6BThZCURzw/78uGuwk+BoMwCgYIKoZIzj0EAwIDSAAwRQIhAIb5XYGeDsLRWyvLBKHdfLfXJv3o4/ykuB/v+dKnvsZAAiA5Nh8DJqX5GNPEG3GuThX3butY/APqCmieaKAXZep2kQ=="
    private static let cmsTimestamped = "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"
    private static let cmsWrongImprint = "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"
    private static let cmsTLSOnly = "MIIDGgYJKoZIhvcNAQcCoIIDCzCCAwcCAQExDTALBglghkgBZQMEAgEwIwYJKoZIhvcNAQcBoBYEFDIUeHHUlGPDSPfCv8KuRAA0XAKWoIIBhjCCAYIwggEnoAMCAQICAQswCgYIKoZIzj0EAwIwITEfMB0GA1UEAwwWUERGIENoZWYgQ01TIFRlc3QgUm9vdDAeFw0yNjAxMDEwMDAwMDBaFw00NjAxMDEwMDAwMDBaMBsxGTAXBgNVBAMMEHRscy5leGFtcGxlLnRlc3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAATX6rJbgwvrdPJIEmb1FaxgK5pchqjAfHnPDtOHRcFWDQEPj0lBFyNFKSt+e4omt+EY2vtqBVu4Hw1gRCnTzL6Oo1YwVDAMBgNVHRMBAf8EAjAAMA4GA1UdDwEB/wQEAwIFoDATBgNVHSUEDDAKBggrBgEFBQcDATAfBgNVHSMEGDAWgBRdIe+voFOFkJRHPD/vy4a7CT4GgzAKBggqhkjOPQQDAgNJADBGAiEAhQ09NqFOxQrkxbRddJpG7d9dXF7+5KiQFOaNEp3xez0CIQCvOqQ9Pbv8X7Ca4Opb4+58SWDYeivLJSwruvU/OsyVrTGCAUIwggE+AgEBMCYwITEfMB0GA1UEAwwWUERGIENoZWYgQ01TIFRlc3QgUm9vdAIBCzALBglghkgBZQMEAgGgga0wGAYJKoZIhvcNAQkDMQsGCSqGSIb3DQEHATAcBgkqhkiG9w0BCQUxDxcNMjYxMjIwMDQxNTU2WjAvBgkqhkiG9w0BCQQxIgQgIoTUnw56iX3uEBT7vBueklfFjdfssOsBDDykaO/wLdwwQgYJKoZIhvcNAQkPMTUwMzALBglghkgBZQMEASowCwYJYIZIAWUDBAEWMAsGCWCGSAFlAwQBAjAKBggqhkiG9w0DBzAKBggqhkjOPQQDAgRIMEYCIQD7DGOPJjEGqYFT4bFTpehBtkZzGB8+zCjdl4fRAvEQrQIhAIp4NO081Qqm7FErJ5AY5MF3MkDLGdEDSw9zmoZRvH0o"
    private static let cmsEncipherOnly = "MIIDHwYJKoZIhvcNAQcCoIIDEDCCAwwCAQExDTALBglghkgBZQMEAgEwIwYJKoZIhvcNAQcBoBYEFDIUeHHUlGPDSPfCv8KuRAA0XAKWoIIBizCCAYcwggEtoAMCAQICAQwwCgYIKoZIzj0EAwIwITEfMB0GA1UEAwwWUERGIENoZWYgQ01TIFRlc3QgUm9vdDAeFw0yNjAxMDEwMDAwMDBaFw00NjAxMDEwMDAwMDBaMCExHzAdBgNVBAMMFlBERiBDaGVmIEVuY2lwaGVyIE9ubHkwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQrmX7xKYdvXyUmfRTGwH/C6pVQ6/+tKPZlsI+oV2xiDHmHrA5GpO277tPyEsXOfa2B2qB9V4axZ8XHdIcI+yKho1YwVDAMBgNVHRMBAf8EAjAAMA4GA1UdDwEB/wQEAwIFIDATBgNVHSUEDDAKBggrBgEFBQcDBDAfBgNVHSMEGDAWgBRdIe+voFOFkJRHPD/vy4a7CT4GgzAKBggqhkjOPQQDAgNIADBFAiEA4v4UhH1Yp/JNeFjjFP2rAXgzgTwcj7uNvtHv9JeF0a0CIDbfY+LQj2DjHDpULvxlZdh7Zh626Rbss1y1xIDCBbfXMYIBQjCCAT4CAQEwJjAhMR8wHQYDVQQDDBZQREYgQ2hlZiBDTVMgVGVzdCBSb290AgEMMAsGCWCGSAFlAwQCAaCBrTAYBgkqhkiG9w0BCQMxCwYJKoZIhvcNAQcBMBwGCSqGSIb3DQEJBTEPFw0yNjEyMjAwNDE1NTZaMC8GCSqGSIb3DQEJBDEiBCAihNSfDnqJfe4QFPu8G56SV8WN1+yw6wEMPKRo7/At3DBCBgkqhkiG9w0BCQ8xNTAzMAsGCWCGSAFlAwQBKjALBglghkgBZQMEARYwCwYJYIZIAWUDBAECMAoGCCqGSIb3DQMHMAoGCCqGSM49BAMCBEgwRgIhAN7a//XXSzTFyHg0wbgtai3WHrxw/CYwCWp7cSZ5KMdzAiEAgGtlogwcF+ok1wovw8OOmspb+EbuvCp/dN0nIymSZyc="
    private static let cmsTimestampedByExpiredTSA = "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"
    private static let cmsMD5 = "MIIEogYJKoZIhvcNAQcCoIIEkzCCBI8CAQExDjAMBggqhkiG9w0CBQUAMCMGCSqGSIb3DQEHAaAWBBQyFHhx1JRjw0j3wr/CrkQANFwClqCCAl8wggJbMIICAaADAgECAgEPMAoGCCqGSM49BAMCMCExHzAdBgNVBAMMFlBERiBDaGVmIENNUyBUZXN0IFJvb3QwHhcNMjYwMTAxMDAwMDAwWhcNNDYwMTAxMDAwMDAwWjAeMRwwGgYDVQQDDBNQREYgQ2hlZiBNRDUgU2lnbmVyMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA52O+X2KT+Rqi6x9DOcU11KCj0xCE5eHNaVfd0pAXhetVbhenMw2dG2sHup4cmfu7W/g46zG7rJcI7ME0gH11bw9oUJZLVb3uGL7+/kMKewBrO08sV+rbh9OO4A8QGYfhTh6iiKR/ok8FDfSrysUWk56J0lGQdKdgmDHa3y9gBjHVmVRri01TnP6DrHdE8vi83Lfbcl1I4aSaRvn4XrPni0AgpvWkEZvSR2Xqxb/AyZOVAdItXFhMkZkk6OCinXTaHQWD2mmvoZZN08YJt90X/9laEPNcJC3z0+kVl3kj0hXZujgahUrhTeb9UyclNuuyZHOLxQHJUpnYFxUtF4Y2qwIDAQABo2IwYDAMBgNVHRMBAf8EAjAAMA4GA1UdDwEB/wQEAwIGwDAfBgNVHSUEGDAWBggrBgEFBQcDBAYKKwYBBAGCNwoDDDAfBgNVHSMEGDAWgBRdIe+voFOFkJRHPD/vy4a7CT4GgzAKBggqhkjOPQQDAgNIADBFAiAg6N9JJ7pzncwLncMgvysov2UcWPrxEnZmL0IiA1xVIgIhAKmrVlyiThJJrzYpjezRtQ3NzLE6uCMERDEr78YDlHb5MYIB8DCCAewCAQEwJjAhMR8wHQYDVQQDDBZQREYgQ2hlZiBDTVMgVGVzdCBSb290AgEPMAwGCCqGSIb3DQIFBQCggZ0wGAYJKoZIhvcNAQkDMQsGCSqGSIb3DQEHATAcBgkqhkiG9w0BCQUxDxcNMjYxMjIwMDQxNTU2WjAfBgkqhkiG9w0BCQQxEgQQJWnFNNrWnrCa+jNWhssm2zBCBgkqhkiG9w0BCQ8xNTAzMAsGCWCGSAFlAwQBKjALBglghkgBZQMEARYwCwYJYIZIAWUDBAECMAoGCCqGSIb3DQMHMA0GCSqGSIb3DQEBAQUABIIBAJB+izFoToVfXPWp4fgX2gyR/BUYFClfhgBoLxwsXv8Lb7WxkGFttbap+WJR1EPJ7gPm4j8WOLPn5lX4hadzV4goN/5mO9rEMp63f/3kuBNZB6q9EICjcz+jEwFpnCw5f6Xr023p+ddu4gDQqUyN2yg+JpQaYLlBlIuXnLug5dOVK6yb/efR+0ia1PDXCtM4ff7orrEJbqPGRIhvBTHE+R2m59zDMpaGHjN4sNkLtKIgCXKT3KSZVHks0uLZhDSreSzxeK8ufzGC3ZsglM3pfNt66BNovqPO9y/MSR6rkzCuRqPTsvJEDstVUC0MO4OB/04acX4/uW1Uj95Z3aHURlI="

    private static func greenPixels(in page: PDFPage, columns: Range<Int> = 0..<Int.max) -> Int {
        let image = page.thumbnail(of: CGSize(width: 400, height: 400), for: .mediaBox)
        guard let cgImage = image.cgImage,
              let context = CGContext(
                data: nil,
                width: cgImage.width,
                height: cgImage.height,
                bitsPerComponent: 8,
                bytesPerRow: cgImage.width * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              ) else { return 0 }
        context.draw(cgImage, in: CGRect(x: 0, y: 0, width: cgImage.width, height: cgImage.height))
        guard let pixels = context.data?.assumingMemoryBound(to: UInt8.self) else { return 0 }
        var count = 0
        for index in stride(from: 0, to: cgImage.width * cgImage.height * 4, by: 4) {
            guard columns.contains((index / 4) % cgImage.width) else { continue }
            let red = pixels[index], green = pixels[index + 1], blue = pixels[index + 2]
            if green > 120, red < 90, blue < 110 { count += 1 }
        }
        return count
    }

    private static func fixtureURL(_ name: String) throws -> URL {
        try XCTUnwrap(Bundle(for: PdfChefSignatureVerifierTests.self).url(forResource: name, withExtension: "pdf"))
    }

    private static func fixtureRoot() throws -> SecCertificate {
        let url = try XCTUnwrap(Bundle(for: PdfChefSignatureVerifierTests.self).url(forResource: "test-root", withExtension: "der"))
        return try XCTUnwrap(SecCertificateCreateWithData(nil, try Data(contentsOf: url) as CFData))
    }

    private func fixtureReport(
        cmsData: Data,
        signedContentDigest: Data,
        now: Date,
        coversWholeDocument: Bool = true,
        hasDSS: Bool = false,
        subfilter: String = "adbe.pkcs7.sha1",
        anchors: [SecCertificate] = PdfChefSignatureVerifier.bundledAnchors
    ) async -> PdfChefSignatureReport {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(returning: PdfChefSignatureVerifier(additionalAnchors: anchors).verifyCMSFixture(
                    cmsData: cmsData,
                    signedContentDigest: signedContentDigest,
                    now: now,
                    coversWholeDocument: coversWholeDocument,
                    hasDSS: hasDSS,
                    subfilter: subfilter
                ))
            }
        }
    }

    private static let realFixtureCMS = """
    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
    """
}

private extension Data {
    init?(hex: String) {
        guard hex.count.isMultiple(of: 2) else { return nil }
        var result = Data()
        var cursor = hex.startIndex
        while cursor < hex.endIndex {
            let next = hex.index(cursor, offsetBy: 2)
            guard let byte = UInt8(hex[cursor..<next], radix: 16) else { return nil }
            result.append(byte)
            cursor = next
        }
        self = result
    }
}
