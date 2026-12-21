import CoreGraphics
import CryptoKit
import Foundation
import OpenSSL
import Security

enum PdfChefSignatureStatus: String, Equatable {
    case valid
    case invalid
    case trusted
    case untrusted
    case expired
    case notYetValid
    case revoked
    case good
    case notPresent
    case indeterminate
    case unsupported
    case offline
}

struct PdfChefSignatureCheck: Equatable {
    let status: PdfChefSignatureStatus
    /// English wording, which is also the key of its translation in Localizable.xcstrings.
    let detail: String
    /// Fills the detail's `%@` with this date, written in the app's language.
    var date: Date? = nil

    var localizedDetail: String {
        guard let date else { return localized(detail) }
        let formatter = DateFormatter()
        formatter.locale = PdfChefLocalization.locale
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        return localized(detail, formatter.string(from: date))
    }
}

struct PdfChefSignatureReport: Equatable {
    let signerName: String?
    let integrity: PdfChefSignatureCheck
    let trust: PdfChefSignatureCheck
    let certificateValidity: PdfChefSignatureCheck
    let revocation: PdfChefSignatureCheck
    let timestampAndLTV: PdfChefSignatureCheck
    let warnings: [String]
    /// SHA-1, MD5 and older algorithms can be forged, so such a signature never earns the verified copy.
    var usesWeakAlgorithm = false
}

final class PdfChefSignatureVerifier: @unchecked Sendable {
    /// Detached checks hold a second copy of the signed bytes in memory, so every check is bounded.
    static let maximumFileSizeBytes: Int64 = 64 * 1024 * 1024
    private static let maximumSignatureCount = 32
    private static let maximumFieldDepth = 32
    private static let maximumCertificateCount = 32
    private static let maximumCMSBytes = 2 * 1024 * 1024
    private static let legacySubfilter = "adbe.pkcs7.sha1"
    /// Digest and signature algorithms a signature can no longer be trusted on: MD2, MD4, MD5 and
    /// SHA-1, alone or paired with RSA, DSA or ECDSA. The same list as Android's
    /// PdfSignatureVerifier.WEAK_ALGORITHM_OIDS.
    static let weakAlgorithmOIDs: Set<String> = [
        "1.2.840.113549.2.2", "1.2.840.113549.2.4", "1.2.840.113549.2.5", "1.3.14.3.2.26",
        "1.2.840.113549.1.1.2", "1.2.840.113549.1.1.3", "1.2.840.113549.1.1.4",
        "1.2.840.113549.1.1.5", "1.3.14.3.2.29", "1.2.840.10040.4.3", "1.2.840.10045.4.1",
    ]
    private static let sha1OIDs: Set<String> = [
        "1.3.14.3.2.26", "1.2.840.113549.1.1.5", "1.3.14.3.2.29", "1.2.840.10040.4.3", "1.2.840.10045.4.1",
    ]
    /// Extended key usages that permit signing documents. A certificate with no extended key
    /// usage is not limited; one limited to other purposes (such as TLS servers) is not accepted.
    static let documentSigningUsages: Set<String> = [
        "2.5.29.37.0", // anyExtendedKeyUsage
        "1.3.6.1.5.5.7.3.4", // emailProtection
        "1.3.6.1.5.5.7.3.36", // documentSigning (RFC 9336)
        "1.2.840.113583.1.1.5", // Adobe Authentic Documents Trust
        "1.3.6.1.4.1.311.10.3.12", // Microsoft document signing
    ]
    private static let timeStampingUsage = "1.3.6.1.5.5.7.3.8"
    /// A timestamp may run this far ahead of the device clock.
    private static let timestampClockSkew: TimeInterval = 5 * 60
    private static let detachedSubfilters: Set<String> = ["adbe.pkcs7.detached", "etsi.cades.detached"]
    /// India's Controller of Certifying Authorities root. It anchors UIDAI e-Aadhaar and other
    /// Indian document-signing certificates but is not in Apple's root store.
    static let ccaIndia2022SHA256 = "9a3fd3176798e842ddcb12c262f11cfacca70a8b84c6ea6fda30842a95a94cd8"

    /// Roots trusted in addition to the device store. A bundled file that does not match its pin is ignored.
    static let bundledAnchors: [SecCertificate] = {
        guard let url = Bundle.main.url(forResource: "cca_india_2022", withExtension: "der"),
              let data = try? Data(contentsOf: url),
              sha256Hex(data) == ccaIndia2022SHA256,
              let certificate = SecCertificateCreateWithData(nil, data as CFData) else { return [] }
        return [certificate]
    }()

    static var isAvailable: Bool { PdfChefOpenSSLCMSAdapter.isSupportedRuntime }

    private let additionalAnchors: [SecCertificate]

    init(additionalAnchors: [SecCertificate] = PdfChefSignatureVerifier.bundledAnchors) {
        self.additionalAnchors = additionalAnchors
    }

    func verifyDocument(
        at url: URL,
        password: String? = nil,
        now: Date = Date()
    ) async -> [PdfChefSignatureReport] {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(returning: self.verifyDocumentSynchronously(
                    at: url,
                    password: password,
                    now: now
                ))
            }
        }
    }

    func verifyDocumentSynchronously(
        at url: URL,
        password: String? = nil,
        now: Date = Date()
    ) -> [PdfChefSignatureReport] {
        dispatchPrecondition(condition: .notOnQueue(.main))

        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              let fileSize = (attributes[.size] as? NSNumber)?.int64Value,
              fileSize > 0 else {
            return [Self.failedReport(.invalid, "The document could not be read safely.")]
        }
        // A large file is not a broken signature: say it is not checked here.
        guard fileSize <= Self.maximumFileSizeBytes else {
            return [Self.failedReport(.unsupported, "This PDF is too large to check its signatures on this device.")]
        }
        guard let document = try? Data(contentsOf: url, options: [.mappedIfSafe]) else {
            return [Self.failedReport(.invalid, "The document could not be read safely.")]
        }

        let candidates: [SignatureCandidate]
        do {
            candidates = try Self.parseSignatures(in: document, password: password)
        } catch let error as VerificationFailure {
            return [Self.failedReport(error.status, error.userDetail)]
        } catch {
            return [Self.failedReport(.invalid, "The signature structure is malformed.")]
        }

        guard !candidates.isEmpty else { return [] }
        return candidates.map { candidate in
            verify(candidate: candidate, document: document, now: now)
        }
    }

    #if DEBUG
    func verifyCMSFixture(
        cmsData: Data,
        signedContentDigest: Data,
        now: Date,
        coversWholeDocument: Bool = true,
        hasDSS: Bool = false,
        subfilter: String = "adbe.pkcs7.sha1"
    ) -> PdfChefSignatureReport {
        let candidate = SignatureCandidate(
            byteRanges: [],
            contents: cmsData,
            subfilter: subfilter,
            coversWholeDocument: coversWholeDocument,
            hasDSS: hasDSS
        )
        return verifyCMS(candidate: candidate, signedContent: .embeddedSHA1(signedContentDigest), now: now)
    }

    func acceptsByteRangeFixture(_ values: [Int], documentSize: Int) -> Bool {
        (try? Self.validateByteRange(values, documentSize: documentSize)) != nil
    }
    #endif

    private func verify(candidate: SignatureCandidate, document: Data, now: Date) -> PdfChefSignatureReport {
        let subfilter = candidate.subfilter.lowercased()
        if subfilter == Self.legacySubfilter {
            guard let digest = Self.sha1(document: document, byteRanges: candidate.byteRanges) else {
                return Self.failedReport(.invalid, "The signed byte range is malformed.")
            }
            return verifyCMS(candidate: candidate, signedContent: .embeddedSHA1(digest), now: now)
        }
        guard Self.detachedSubfilters.contains(subfilter) else {
            return Self.failedReport(.unsupported, "This signature format is not supported on this device.")
        }

        // Detached signatures cover the original file bytes, including any encrypted objects.
        var signedBytes = Data(capacity: candidate.byteRanges.reduce(0) { $0 + $1.count })
        for range in candidate.byteRanges {
            signedBytes.append(document[range])
        }
        return verifyCMS(candidate: candidate, signedContent: .detached(signedBytes), now: now)
    }

    private func verifyCMS(
        candidate: SignatureCandidate,
        signedContent: SignedContent,
        now: Date
    ) -> PdfChefSignatureReport {
        guard PdfChefOpenSSLCMSAdapter.isSupportedRuntime else {
            return Self.failedReport(.unsupported, "Signature verification is unavailable with this cryptographic runtime.")
        }
        guard let decoded = Self.decodeCMS(paddedContents: candidate.contents) else {
            return Self.failedReport(.invalid, "The signature container is malformed.")
        }
        defer { CMS_ContentInfo_free(decoded) }

        switch signedContent {
        case .embeddedSHA1(let signedDigest):
            guard Self.cmsEmbeddedContent(decoded) == signedDigest else {
                return Self.failedReport(.invalid, "The signed bytes no longer match this document.")
            }
            guard Self.verifyCryptographicSignature(decoded, detachedContent: nil) else {
                return Self.failedReport(.invalid, "The cryptographic signature is invalid.")
            }
        case .detached(let signedBytes):
            guard CMS_is_detached(decoded) == 1 else {
                return Self.failedReport(.invalid, "The signature container does not match its declared format.")
            }
            guard Self.verifyCryptographicSignature(decoded, detachedContent: signedBytes) else {
                return Self.failedReport(.invalid, "The signed bytes no longer match this document, or the signature is invalid.")
            }
        }

        guard let certificates = Self.certificates(from: decoded), let signer = certificates.first else {
            return Self.failedReport(.unsupported, "The CMS signer could not be resolved unambiguously.")
        }
        let signerName = Self.commonName(signer)
        // Certificates are checked at a trusted timestamp's time, never at a time the signer
        // only claims. Without a valid timestamp they are checked as of now.
        let timestamp = validatedTimestamp(of: decoded, now: now)
        let checkedAt = timestamp.time ?? now
        let timestamped = timestamp.time != nil
        let validity = Self.certificateValidity(signer, at: checkedAt, timestamped: timestamped)
        let trust = evaluateTrust(certificates: certificates, at: checkedAt, timestamped: timestamped)
        let timestampCheck: PdfChefSignatureCheck
        switch timestamp {
        case .valid(let time):
            timestampCheck = PdfChefSignatureCheck(
                status: .valid,
                detail: "A trusted timestamp dated %@ was verified. Certificates were checked at that time.",
                date: time
            )
        case .invalid:
            timestampCheck = PdfChefSignatureCheck(
                status: .invalid,
                detail: "A timestamp is present but could not be verified, so certificates were checked as of now."
            )
        case .absent where candidate.hasDSS:
            timestampCheck = PdfChefSignatureCheck(
                status: .unsupported,
                detail: "Long-term validation data is present but cannot be validated on this device. Certificates were checked as of now."
            )
        case .absent:
            timestampCheck = PdfChefSignatureCheck(
                status: .notPresent,
                detail: "No trusted timestamp is present, so certificates were checked as of now."
            )
        }
        let integrityDetail = candidate.coversWholeDocument
            ? "The signed byte range matches the complete document."
            : "The signed byte range is intact, but later unsigned document data is present."
        var warnings: [String] = []
        let algorithms = Self.signerAlgorithmOIDs(decoded)
        let isLegacy = candidate.subfilter.lowercased() == Self.legacySubfilter
        let usesWeakAlgorithm = isLegacy || !algorithms.isDisjoint(with: Self.weakAlgorithmOIDs)
        if isLegacy || !algorithms.isDisjoint(with: Self.sha1OIDs) {
            warnings.append("This signature uses legacy SHA-1 digesting.")
        } else if usesWeakAlgorithm {
            warnings.append("This signature uses an outdated algorithm that can be forged.")
        }
        if !candidate.coversWholeDocument {
            warnings.append("Unsigned changes follow the signed document revision.")
        }

        return PdfChefSignatureReport(
            signerName: signerName,
            integrity: PdfChefSignatureCheck(
                status: candidate.coversWholeDocument ? .valid : .indeterminate,
                detail: integrityDetail
            ),
            trust: trust,
            certificateValidity: validity,
            revocation: PdfChefSignatureCheck(status: .offline, detail: "PDF Chef checks signatures on this device without contacting certificate revocation services."),
            timestampAndLTV: timestampCheck,
            warnings: warnings,
            usesWeakAlgorithm: usesWeakAlgorithm
        )
    }

    private static func parseSignatures(in document: Data, password: String?) throws -> [SignatureCandidate] {
        let pdf = try openDocument(document, password: password)
        return try withExtendedLifetime(pdf) {
            guard let catalog = pdf.catalog else {
                throw VerificationFailure(.invalid, "The signature structure is malformed.")
            }
            var dssObject: CGPDFObjectRef?
            let hasDSS = CGPDFDictionaryGetObject(catalog, "DSS", &dssObject)
            guard let signatures = try signatureDictionaries(in: catalog) else {
                if document.range(of: Data("/ByteRange".utf8)) != nil {
                    throw VerificationFailure(.unsupported, "A signature structure exists but could not be read safely.")
                }
                return []
            }

            let candidates = try signatures.map {
                try signatureCandidate(from: $0, document: document, hasDSS: hasDSS, comparesParsedContents: !pdf.isEncrypted)
            }
            if pdf.isEncrypted, !candidates.isEmpty {
                try requireGapsAreSignatureContents(candidates, of: signatures, document: document, password: password)
            }
            return candidates
        }
    }

    private static func openDocument(_ document: Data, password: String?) throws -> CGPDFDocument {
        guard let provider = CGDataProvider(data: document as CFData),
              let pdf = CGPDFDocument(provider) else {
            throw VerificationFailure(.invalid, "The signature structure is malformed.")
        }
        if pdf.isEncrypted && !pdf.isUnlocked {
            guard let password, pdf.unlockWithPassword(password) else {
                throw VerificationFailure(.invalid, "The PDF password is required or incorrect.")
            }
        }
        return pdf
    }

    /// Signature dictionaries in AcroForm field order, or nil when the document has no form fields.
    private static func signatureDictionaries(in catalog: CGPDFDictionaryRef) throws -> [CGPDFDictionaryRef]? {
        guard let acroForm = dictionary(named: "AcroForm", in: catalog),
              let fields = array(named: "Fields", in: acroForm) else { return nil }
        var signatures: [CGPDFDictionaryRef] = []
        try collectSignatureFields(fields, inheritedType: nil, depth: 0, signatures: &signatures)
        return signatures
    }

    private static func collectSignatureFields(
        _ fields: CGPDFArrayRef,
        inheritedType: String?,
        depth: Int,
        signatures: inout [CGPDFDictionaryRef]
    ) throws {
        guard depth <= maximumFieldDepth else {
            throw VerificationFailure(.unsupported, "The signature field structure is too deeply nested to inspect safely.")
        }
        for index in 0..<CGPDFArrayGetCount(fields) {
            var object: CGPDFObjectRef?
            var field: CGPDFDictionaryRef?
            guard CGPDFArrayGetObject(fields, index, &object),
                  let object,
                  CGPDFObjectGetValue(object, .dictionary, &field),
                  let field else {
                throw VerificationFailure(.invalid, "The signature field structure is malformed.")
            }

            let fieldType = name(named: "FT", in: field) ?? inheritedType
            if fieldType == "Sig", let signature = dictionary(named: "V", in: field) {
                guard signatures.count < maximumSignatureCount else {
                    throw VerificationFailure(.unsupported, "This document contains too many signatures to inspect safely.")
                }
                signatures.append(signature)
            }

            if let kids = array(named: "Kids", in: field) {
                try collectSignatureFields(kids, inheritedType: fieldType, depth: depth + 1, signatures: &signatures)
            }
        }
    }

    /// CoreGraphics decrypts every string of an encrypted PDF, including a signature's /Contents,
    /// which the PDF format leaves unencrypted, so the raw gap cannot be compared with it. Changing
    /// one byte of a signature's own gap must change what that signature dictionary reads as
    /// /Contents. If it does not, the gap is some other string, and the bytes it leaves unsigned
    /// could be visible content rather than the signature.
    private static func requireGapsAreSignatureContents(
        _ candidates: [SignatureCandidate],
        of signatures: [CGPDFDictionaryRef],
        document: Data,
        password: String?
    ) throws {
        let mismatch = VerificationFailure(.invalid, "The signature container does not match the signed byte range.")
        var altered = Data(document)
        for (index, candidate) in candidates.enumerated() {
            // The first hex digit is the first byte of the value (the IV for AES), so padding stays valid.
            guard let digit = (candidate.byteRanges[0].upperBound..<candidate.byteRanges[1].lowerBound)
                .first(where: { hexNibble(altered[$0]) != nil }) else { throw mismatch }
            let original = altered[digit]
            altered[digit] = original == UInt8(ascii: "0") ? UInt8(ascii: "1") : UInt8(ascii: "0")
            defer { altered[digit] = original }

            let alteredPDF = try openDocument(altered, password: password)
            try withExtendedLifetime(alteredPDF) {
                guard let catalog = alteredPDF.catalog,
                      let alteredSignatures = try signatureDictionaries(in: catalog),
                      alteredSignatures.count == signatures.count,
                      let before = pdfStringData(named: "Contents", in: signatures[index]),
                      let after = pdfStringData(named: "Contents", in: alteredSignatures[index]),
                      before.count == after.count,
                      before != after else { throw mismatch }
            }
        }
    }

    private static func signatureCandidate(
        from signature: CGPDFDictionaryRef,
        document: Data,
        hasDSS: Bool,
        comparesParsedContents: Bool
    ) throws -> SignatureCandidate {
        guard let byteRange = array(named: "ByteRange", in: signature),
              CGPDFArrayGetCount(byteRange) == 4 else {
            throw VerificationFailure(.invalid, "The signed byte range is malformed.")
        }
        var values: [Int] = []
        for index in 0..<4 {
            var integer: CGPDFInteger = 0
            guard CGPDFArrayGetInteger(byteRange, index, &integer), integer >= 0 else {
                throw VerificationFailure(.invalid, "The signed byte range is malformed.")
            }
            values.append(Int(integer))
        }
        let ranges = try validateByteRange(values, documentSize: document.count)

        guard let subfilter = name(named: "SubFilter", in: signature) else {
            throw VerificationFailure(.invalid, "The signature format is missing.")
        }
        guard let parsedContents = pdfStringData(named: "Contents", in: signature) else {
            throw VerificationFailure(.invalid, "The signature container is missing.")
        }

        // The unsigned gap may hold nothing but the hex signature, written directly after this
        // dictionary's /Contents key as the PDF format requires, so its bytes are the container.
        let gap = ranges[0].upperBound..<ranges[1].lowerBound
        guard !gap.isEmpty,
              gap.count <= 4 * maximumCMSBytes,
              followsContentsKey(gap.lowerBound, in: document),
              let rawContents = decodeContentsGap(document[gap]),
              rawContents.count <= maximumCMSBytes,
              !comparesParsedContents || rawContents == parsedContents else {
            throw VerificationFailure(.invalid, "The signature container does not match the signed byte range.")
        }

        return SignatureCandidate(
            byteRanges: ranges,
            contents: rawContents,
            subfilter: subfilter,
            coversWholeDocument: ranges[0].lowerBound == 0 && ranges[1].upperBound == document.count,
            hasDSS: hasDSS
        )
    }

    private static func dictionary(named key: String, in dictionary: CGPDFDictionaryRef) -> CGPDFDictionaryRef? {
        var value: CGPDFDictionaryRef?
        return CGPDFDictionaryGetDictionary(dictionary, key, &value) ? value : nil
    }

    private static func array(named key: String, in dictionary: CGPDFDictionaryRef) -> CGPDFArrayRef? {
        var value: CGPDFArrayRef?
        return CGPDFDictionaryGetArray(dictionary, key, &value) ? value : nil
    }

    private static func name(named key: String, in dictionary: CGPDFDictionaryRef) -> String? {
        var value: UnsafePointer<CChar>?
        guard CGPDFDictionaryGetName(dictionary, key, &value), let value else { return nil }
        return String(cString: value)
    }

    private static func pdfStringData(named key: String, in dictionary: CGPDFDictionaryRef) -> Data? {
        var value: CGPDFStringRef?
        guard CGPDFDictionaryGetString(dictionary, key, &value), let value,
              let bytes = CGPDFStringGetBytePtr(value) else { return nil }
        return Data(bytes: bytes, count: CGPDFStringGetLength(value))
    }

    private static func validateByteRange(_ values: [Int], documentSize: Int) throws -> [Range<Int>] {
        guard values.count == 4,
              values.allSatisfy({ $0 >= 0 }),
              values[1] <= documentSize - values[0],
              values[3] <= documentSize - values[2] else {
            throw VerificationFailure(.invalid, "The signed byte range is malformed.")
        }
        let first = values[0]..<(values[0] + values[1])
        let second = values[2]..<(values[2] + values[3])
        guard first.lowerBound == 0,
              first.upperBound <= second.lowerBound,
              second.upperBound <= documentSize else {
            throw VerificationFailure(.invalid, "The signed byte range is malformed.")
        }
        return [first, second]
    }

    private static func followsContentsKey(_ offset: Int, in document: Data) -> Bool {
        let whitespace: Set<UInt8> = [0, 9, 10, 12, 13, 32]
        var end = offset
        while end > 0, whitespace.contains(document[end - 1]) { end -= 1 }
        let key = Data("/Contents".utf8)
        let start = end - key.count
        guard start >= 0, document[start..<end].elementsEqual(key) else { return false }

        // The key must be syntax, not comment text: `% /Contents` on the line above an
        // indirect string would otherwise pass for this dictionary's direct value. Anything
        // this line scan cannot read with certainty is rejected.
        var index = start
        while index > 0, document[index - 1] != 10, document[index - 1] != 13 { index -= 1 }
        var stringDepth = 0
        while index < start {
            switch document[index] {
            case UInt8(ascii: "\\") where stringDepth > 0:
                index += 1
            case UInt8(ascii: "("):
                stringDepth += 1
            case UInt8(ascii: ")"):
                guard stringDepth > 0 else { return false }
                stringDepth -= 1
            case UInt8(ascii: "%") where stringDepth == 0:
                return false
            default:
                break
            }
            index += 1
        }
        return stringDepth == 0
    }

    private static func decodeContentsGap(_ gap: Data.SubSequence) -> Data? {
        let whitespace: Set<UInt8> = [0, 9, 10, 12, 13, 32]
        guard let first = gap.firstIndex(where: { !whitespace.contains($0) }),
              let last = gap.lastIndex(where: { !whitespace.contains($0) }),
              gap[first] == 0x3c,
              gap[last] == 0x3e,
              first < last else { return nil }
        let afterFirst = gap.index(after: first)
        guard afterFirst < last,
              gap[afterFirst] != 0x3c,
              gap[..<first].allSatisfy(whitespace.contains),
              gap[gap.index(after: last)...].allSatisfy(whitespace.contains) else { return nil }

        let filtered = gap[afterFirst..<last].filter { !whitespace.contains($0) }
        guard filtered.count.isMultiple(of: 2) else { return nil }
        var bytes = [UInt8]()
        bytes.reserveCapacity(filtered.count / 2)
        var index = 0
        while index < filtered.count {
            guard let high = hexNibble(filtered[index]),
                  let low = hexNibble(filtered[index + 1]) else { return nil }
            bytes.append((high << 4) | low)
            index += 2
        }
        return Data(bytes)
    }

    private static func hexNibble(_ value: UInt8) -> UInt8? {
        switch value {
        case 48...57: return value - 48
        case 65...70: return value - 65 + 10
        case 97...102: return value - 97 + 10
        default: return nil
        }
    }

    /// The /Contents gap holds one CMS object, DER or BER (indefinite lengths too), padded with
    /// zeros. OpenSSL finds where the object ends; everything after it must be padding.
    private static func decodeCMS(paddedContents data: Data) -> OpaquePointer? {
        guard case let (cms, consumed)? = decodeCMSPrefix(data) else { return nil }
        guard data.dropFirst(consumed).allSatisfy({ $0 == 0 }) else {
            CMS_ContentInfo_free(cms)
            return nil
        }
        return cms
    }

    private static func decodeCMSPrefix(_ data: Data) -> (OpaquePointer, Int)? {
        data.withUnsafeBytes { bytes -> (OpaquePointer, Int)? in
            guard let base = bytes.bindMemory(to: UInt8.self).baseAddress, !bytes.isEmpty else { return nil }
            var cursor: UnsafePointer<UInt8>? = base
            guard let cms = d2i_CMS_ContentInfo(nil, &cursor, bytes.count), let cursor else { return nil }
            let consumed = cursor - base
            guard consumed > 0, consumed <= bytes.count else {
                CMS_ContentInfo_free(cms)
                return nil
            }
            return (cms, consumed)
        }
    }

    private static func sha1(document: Data, byteRanges: [Range<Int>]) -> Data? {
        guard byteRanges.count == 2, let context = EVP_MD_CTX_new() else { return nil }
        defer { EVP_MD_CTX_free(context) }
        guard EVP_DigestInit_ex(context, EVP_sha1(), nil) == 1 else { return nil }
        let didUpdate = document.withUnsafeBytes { raw -> Bool in
            guard let base = raw.baseAddress else { return false }
            for range in byteRanges {
                guard EVP_DigestUpdate(context, base.advanced(by: range.lowerBound), range.count) == 1 else {
                    return false
                }
            }
            return true
        }
        guard didUpdate else { return nil }
        var digest = [UInt8](repeating: 0, count: Int(EVP_MAX_MD_SIZE))
        var digestLength: UInt32 = 0
        guard EVP_DigestFinal_ex(context, &digest, &digestLength) == 1 else { return nil }
        return Data(digest.prefix(Int(digestLength)))
    }

    private static func cmsEmbeddedContent(_ cms: OpaquePointer) -> Data? {
        guard let holder = CMS_get0_content(cms), let content = holder.pointee else { return nil }
        let length = ASN1_STRING_length(content)
        guard length >= 0, let bytes = ASN1_STRING_get0_data(content) else { return nil }
        return Data(bytes: bytes, count: Int(length))
    }

    /// Checks the signed attributes, message digest and signature value. Chain trust is
    /// evaluated separately by Security, so OpenSSL's own certificate checks stay off.
    private static func verifyCryptographicSignature(_ cms: OpaquePointer, detachedContent: Data?) -> Bool {
        guard let output = BIO_new(BIO_s_null()) else { return false }
        defer { BIO_free(output) }
        let flags = UInt32(CMS_BINARY | CMS_NO_SIGNER_CERT_VERIFY)
        guard let detachedContent else {
            return CMS_verify(cms, nil, nil, nil, output, flags) == 1
        }
        return detachedContent.withUnsafeBytes { raw -> Bool in
            guard let base = raw.baseAddress,
                  let length = Int32(exactly: raw.count),
                  let input = BIO_new_mem_buf(base, length) else { return false }
            defer { BIO_free(input) }
            return CMS_verify(cms, nil, nil, input, output, flags) == 1
        }
    }

    /// The dotted digest and signature algorithm OIDs of every signer.
    private static func signerAlgorithmOIDs(_ cms: OpaquePointer) -> Set<String> {
        guard let signerInfos = CMS_get0_SignerInfos(cms) else { return [] }
        var result: Set<String> = []
        for index in 0..<OPENSSL_sk_num(signerInfos) {
            guard let signerInfo = OPENSSL_sk_value(signerInfos, index) else { continue }
            var digestAlgorithm: UnsafeMutablePointer<X509_ALGOR>?
            var signatureAlgorithm: UnsafeMutablePointer<X509_ALGOR>?
            CMS_SignerInfo_get0_algs(OpaquePointer(signerInfo), nil, nil, &digestAlgorithm, &signatureAlgorithm)
            for algorithm in [digestAlgorithm, signatureAlgorithm] {
                guard let object = algorithm?.pointee.algorithm else { continue }
                var buffer = [CChar](repeating: 0, count: 128)
                let length = OBJ_obj2txt(&buffer, Int32(buffer.count), object, 1)
                if length > 0, Int(length) < buffer.count { result.insert(String(cString: buffer)) }
            }
        }
        return result
    }

    private static func certificates(from cms: OpaquePointer) -> [SecCertificate]? {
        guard let stack = CMS_get1_certs(cms) else { return nil }
        defer {
            for index in 0..<OPENSSL_sk_num(stack) {
                if let value = OPENSSL_sk_value(stack, index) {
                    X509_free(OpaquePointer(value))
                }
            }
            OPENSSL_sk_free(stack)
        }

        let signerStack = CMS_get0_signers(cms)
        defer { if let signerStack { OPENSSL_sk_free(signerStack) } }
        guard let signerDER = signerStack.flatMap({ signerStack -> Data? in
            guard OPENSSL_sk_num(signerStack) == 1,
                  let value = OPENSSL_sk_value(signerStack, 0) else { return nil }
            return derCertificate(OpaquePointer(value))
        }), let signer = SecCertificateCreateWithData(nil, signerDER as CFData) else { return nil }
        var result: [SecCertificate] = [signer]
        let count = min(OPENSSL_sk_num(stack), Int32(maximumCertificateCount))
        for index in 0..<count {
            guard let raw = OPENSSL_sk_value(stack, index) else { continue }
            let x509 = OpaquePointer(raw)
            guard let der = derCertificate(x509),
                  der != signerDER,
                  let certificate = SecCertificateCreateWithData(nil, der as CFData) else { continue }
            result.append(certificate)
        }
        return result
    }

    private static func derCertificate(_ certificate: OpaquePointer) -> Data? {
        let length = i2d_X509(certificate, nil)
        guard length > 0 else { return nil }
        var data = Data(count: Int(length))
        let written = data.withUnsafeMutableBytes { raw -> Int32 in
            guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return 0 }
            var cursor: UnsafeMutablePointer<UInt8>? = base
            return i2d_X509(certificate, &cursor)
        }
        return written == length ? data : nil
    }

    private static func commonName(_ certificate: SecCertificate) -> String? {
        SecCertificateCopySubjectSummary(certificate) as String?
    }

    private func evaluateTrust(certificates: [SecCertificate], at date: Date, timestamped: Bool) -> PdfChefSignatureCheck {
        guard let signer = certificates.first else {
            return PdfChefSignatureCheck(status: .indeterminate, detail: "The signer certificate is unavailable.")
        }
        // A certificate issued only for other purposes, such as a website's TLS certificate,
        // does not vouch for a document even when its chain is trusted.
        guard Self.allowsDocumentSigning(signer) else {
            return PdfChefSignatureCheck(status: .untrusted, detail: "The signer certificate is not issued for signing documents.")
        }
        guard let root = trustedRoot(of: certificates, at: date) else {
            return PdfChefSignatureCheck(
                status: .indeterminate,
                detail: timestamped
                    ? "Trust could not be established at the timestamp’s time; the issuer may be untrusted or the chain may be incomplete."
                    : "Trust could not be established at the current time; the issuer may be untrusted, a certificate may have expired, or the chain may be incomplete."
            )
        }
        if root == Self.ccaIndia2022SHA256 {
            return PdfChefSignatureCheck(
                status: .trusted,
                detail: "The signer certificate chains to CCA India 2022, the root of India’s Controller of Certifying Authorities, which PDF Chef trusts."
            )
        }
        if additionalAnchors.contains(where: { Self.sha256Hex(SecCertificateCopyData($0) as Data) == root }) {
            return PdfChefSignatureCheck(status: .trusted, detail: "The signer certificate chains to a root bundled with PDF Chef.")
        }
        return PdfChefSignatureCheck(status: .trusted, detail: "The signer certificate chains to an Apple-trusted authority.")
    }

    /// The SHA-256 of the root that anchors this chain at `date`, or nil when it is not trusted.
    /// Embedded certificates are chain material only; anchors come from Apple's root store and
    /// this app. A root the person installed and trusted in Settings (often a work proxy's)
    /// does not count, as on Android, where only system roots count.
    private func trustedRoot(of certificates: [SecCertificate], at date: Date) -> String? {
        var trust: SecTrust?
        var result = SecTrustResultType.invalid
        guard !certificates.isEmpty,
              SecTrustCreateWithCertificates(certificates as CFArray, SecPolicyCreateBasicX509(), &trust) == errSecSuccess,
              let trust,
              additionalAnchors.isEmpty
                || (SecTrustSetAnchorCertificates(trust, additionalAnchors as CFArray) == errSecSuccess
                    && SecTrustSetAnchorCertificatesOnly(trust, false) == errSecSuccess),
              SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
              SecTrustSetVerifyDate(trust, date as CFDate) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil),
              SecTrustGetTrustResult(trust, &result) == errSecSuccess,
              Self.isAnchoredBySystemOrApp(result),
              let root = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.last else { return nil }
        return Self.sha256Hex(SecCertificateCopyData(root) as Data)
    }

    /// Apple's roots and this app's anchors give `.unspecified`; a root the person trusted in
    /// Settings gives `.proceed` (checked on the iOS 27 simulator, 20 Dec 2026).
    static func isAnchoredBySystemOrApp(_ result: SecTrustResultType) -> Bool {
        result == .unspecified
    }

    /// Key usage, when present, must allow signatures (digitalSignature or nonRepudiation), and
    /// extended key usage, when present, must name a document-signing purpose.
    static func allowsDocumentSigning(_ certificate: SecCertificate) -> Bool {
        withX509(certificate) { x509 in
            let flags = X509_get_extension_flags(x509)
            guard flags & UInt32(EXFLAG_INVALID) == 0 else { return false }
            if flags & UInt32(EXFLAG_KUSAGE) != 0 {
                let signatureUsages = UInt32(X509v3_KU_DIGITAL_SIGNATURE | X509v3_KU_NON_REPUDIATION)
                guard X509_get_key_usage(x509) & signatureUsages != 0 else { return false }
            }
            guard let usages = extendedKeyUsages(x509) else { return true }
            return !usages.isDisjoint(with: documentSigningUsages)
        } ?? false
    }

    /// The dotted extended key usage OIDs, nil when the certificate has none, or empty when the
    /// extension cannot be read (which then permits nothing).
    private static func extendedKeyUsages(_ x509: OpaquePointer) -> Set<String>? {
        guard X509_get_ext_by_NID(x509, NID_ext_key_usage, -1) >= 0 else { return nil }
        guard let raw = X509_get_ext_d2i(x509, NID_ext_key_usage, nil, nil) else { return [] }
        let stack = OpaquePointer(raw)
        defer { EXTENDED_KEY_USAGE_free(stack) }
        var result: Set<String> = []
        for index in 0..<OPENSSL_sk_num(stack) {
            guard let object = OPENSSL_sk_value(stack, index) else { continue }
            var buffer = [CChar](repeating: 0, count: 128)
            let length = OBJ_obj2txt(&buffer, Int32(buffer.count), OpaquePointer(object), 1)
            guard length > 0, Int(length) < buffer.count else { continue }
            result.insert(String(cString: buffer))
        }
        return result
    }

    private static func withX509<T>(_ certificate: SecCertificate, _ body: (OpaquePointer) -> T?) -> T? {
        let der = SecCertificateCopyData(certificate) as Data
        let x509 = der.withUnsafeBytes { raw -> OpaquePointer? in
            guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return nil }
            var cursor: UnsafePointer<UInt8>? = base
            return d2i_X509(nil, &cursor, der.count)
        }
        guard let x509 else { return nil }
        defer { X509_free(x509) }
        return body(x509)
    }

    private enum TimestampOutcome {
        case absent
        case invalid
        case valid(Date)

        var time: Date? {
            if case .valid(let time) = self { return time }
            return nil
        }
    }

    /// Validates an RFC 3161 timestamp token in the signer's unsigned attributes: its own
    /// signature, a message imprint equal to the hash of this signature's value, and a TSA
    /// certificate for time stamping that chains to a trusted root at the timestamp's time, as on
    /// Android: a TSA certificate that expired after it stamped still vouches for that time.
    /// Its time is genTime.
    private func validatedTimestamp(of cms: OpaquePointer, now: Date) -> TimestampOutcome {
        guard let signerInfos = CMS_get0_SignerInfos(cms), OPENSSL_sk_num(signerInfos) == 1,
              let rawSignerInfo = OPENSSL_sk_value(signerInfos, 0) else { return .absent }
        let signerInfo = OpaquePointer(rawSignerInfo)
        let location = CMS_unsigned_get_attr_by_NID(signerInfo, NID_id_smime_aa_timeStampToken, -1)
        guard location >= 0 else { return .absent }
        guard CMS_unsigned_get_attr_by_NID(signerInfo, NID_id_smime_aa_timeStampToken, location) < 0,
              let attribute = CMS_unsigned_get_attr(signerInfo, location),
              X509_ATTRIBUTE_count(attribute) == 1,
              let rawToken = X509_ATTRIBUTE_get0_data(attribute, 0, V_ASN1_SEQUENCE, nil),
              let signatureValue = CMS_SignerInfo_get0_signature(signerInfo).flatMap(Self.bytes),
              let tokenBytes = Self.bytes(rawToken.assumingMemoryBound(to: ASN1_STRING.self)),
              case let (token, consumed)? = Self.decodeCMSPrefix(tokenBytes) else { return .invalid }
        defer { CMS_ContentInfo_free(token) }
        guard consumed == tokenBytes.count,
              let contentType = CMS_get0_eContentType(token),
              OBJ_obj2nid(contentType) == NID_id_smime_ct_TSTInfo,
              let tstInfoBytes = Self.cmsEmbeddedContent(token),
              Self.verifyCryptographicSignature(token, detachedContent: nil),
              let tsaCertificates = Self.certificates(from: token),
              let tsa = tsaCertificates.first,
              Self.withX509(tsa, { Self.extendedKeyUsages($0)?.contains(Self.timeStampingUsage) }) == true
        else { return .invalid }

        let tstInfo = tstInfoBytes.withUnsafeBytes { raw -> OpaquePointer? in
            guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return nil }
            var cursor: UnsafePointer<UInt8>? = base
            return d2i_TS_TST_INFO(nil, &cursor, tstInfoBytes.count)
        }
        guard let tstInfo else { return .invalid }
        defer { TS_TST_INFO_free(tstInfo) }
        guard let imprint = TS_TST_INFO_get_msg_imprint(tstInfo),
              let algorithm = TS_MSG_IMPRINT_get_algo(imprint)?.pointee.algorithm,
              let expected = TS_MSG_IMPRINT_get_msg(imprint).flatMap(Self.bytes),
              let actual = Self.digest(signatureValue, nid: OBJ_obj2nid(algorithm)),
              actual == expected,
              let time = Self.date(from: TS_TST_INFO_get_time(tstInfo)),
              time <= now.addingTimeInterval(Self.timestampClockSkew),
              trustedRoot(of: tsaCertificates, at: time) != nil else { return .invalid }
        return .valid(time)
    }

    private static func bytes(_ string: UnsafeMutablePointer<ASN1_STRING>) -> Data? {
        let length = ASN1_STRING_length(string)
        guard length > 0, let bytes = ASN1_STRING_get0_data(string) else { return nil }
        return Data(bytes: bytes, count: Int(length))
    }

    /// SHA-1 and SHA-2 only; a timestamp imprint in any other digest is not accepted.
    private static func digest(_ data: Data, nid: Int32) -> Data? {
        guard [NID_sha1, NID_sha256, NID_sha384, NID_sha512].contains(nid),
              let type = EVP_get_digestbyname(OBJ_nid2sn(nid)) else { return nil }
        var output = [UInt8](repeating: 0, count: Int(EVP_MAX_MD_SIZE))
        var length: UInt32 = 0
        let didHash = data.withUnsafeBytes { raw -> Bool in
            EVP_Digest(raw.baseAddress, raw.count, &output, &length, type, nil) == 1
        }
        return didHash ? Data(output.prefix(Int(length))) : nil
    }

    private static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static func certificateValidity(_ certificate: SecCertificate, at date: Date, timestamped: Bool) -> PdfChefSignatureCheck {
        guard let dates = certificateDates(certificate) else {
            return PdfChefSignatureCheck(status: .indeterminate, detail: "Certificate validity dates could not be read.")
        }
        if date < dates.notBefore {
            return PdfChefSignatureCheck(status: .notYetValid, detail: "The signer certificate is not valid yet.")
        }
        if date > dates.notAfter {
            return PdfChefSignatureCheck(status: .expired, detail: "The signer certificate has expired.")
        }
        return PdfChefSignatureCheck(
            status: .valid,
            detail: timestamped
                ? "The signer certificate was valid at the time of the trusted timestamp."
                : "The signer certificate is valid at this device’s current time."
        )
    }

    private static func certificateDates(_ certificate: SecCertificate) -> (notBefore: Date, notAfter: Date)? {
        withX509(certificate) { x509 -> (notBefore: Date, notAfter: Date)? in
            guard let start = date(from: X509_get0_notBefore(x509)),
                  let end = date(from: X509_get0_notAfter(x509)) else { return nil }
            return (start, end)
        }
    }

    private static func date(from value: UnsafePointer<ASN1_TIME>?) -> Date? {
        guard let value else { return nil }
        var components = tm()
        guard ASN1_TIME_to_tm(value, &components) == 1 else { return nil }
        var dateComponents = DateComponents()
        dateComponents.calendar = Calendar(identifier: .gregorian)
        dateComponents.timeZone = TimeZone(secondsFromGMT: 0)
        dateComponents.year = Int(components.tm_year) + 1900
        dateComponents.month = Int(components.tm_mon) + 1
        dateComponents.day = Int(components.tm_mday)
        dateComponents.hour = Int(components.tm_hour)
        dateComponents.minute = Int(components.tm_min)
        dateComponents.second = Int(components.tm_sec)
        return dateComponents.date
    }

    private static func failedReport(_ status: PdfChefSignatureStatus, _ detail: String) -> PdfChefSignatureReport {
        PdfChefSignatureReport(
            signerName: nil,
            integrity: PdfChefSignatureCheck(status: status, detail: detail),
            trust: PdfChefSignatureCheck(status: .indeterminate, detail: "Signer trust was not evaluated."),
            certificateValidity: PdfChefSignatureCheck(status: .indeterminate, detail: "Certificate validity was not evaluated."),
            revocation: PdfChefSignatureCheck(status: .indeterminate, detail: "Revocation status was not evaluated."),
            timestampAndLTV: PdfChefSignatureCheck(status: .indeterminate, detail: "Timestamp and long-term validation were not evaluated."),
            warnings: []
        )
    }
}

private enum PdfChefOpenSSLCMSAdapter {
    // The binary package is pinned. Refuse a different ABI line instead of making
    // optimistic verification claims after an unreviewed dependency change.
    static var isSupportedRuntime: Bool {
        OPENSSL_version_major() == 3
            && OPENSSL_version_minor() == 6
            && OPENSSL_version_patch() >= 3
    }
}

private enum SignedContent {
    /// adbe.pkcs7.sha1 embeds the SHA-1 digest of the signed ranges as its content.
    case embeddedSHA1(Data)
    /// Detached formats sign the concatenated ranges themselves.
    case detached(Data)
}

private struct SignatureCandidate {
    let byteRanges: [Range<Int>]
    let contents: Data
    let subfilter: String
    let coversWholeDocument: Bool
    let hasDSS: Bool
}

private struct VerificationFailure: Error {
    let status: PdfChefSignatureStatus
    let userDetail: String

    init(_ status: PdfChefSignatureStatus, _ userDetail: String) {
        self.status = status
        self.userDetail = userDetail
    }
}
