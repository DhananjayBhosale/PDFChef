package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.bouncycastle.asn1.ASN1ObjectIdentifier;
import org.bouncycastle.asn1.DERSet;
import org.bouncycastle.asn1.cms.Attribute;
import org.bouncycastle.asn1.cms.AttributeTable;
import org.bouncycastle.asn1.pkcs.PKCSObjectIdentifiers;
import org.bouncycastle.asn1.x500.X500Name;
import org.bouncycastle.asn1.x509.BasicConstraints;
import org.bouncycastle.asn1.x509.ExtendedKeyUsage;
import org.bouncycastle.asn1.x509.Extension;
import org.bouncycastle.asn1.x509.KeyPurposeId;
import org.bouncycastle.asn1.x509.KeyUsage;
import org.bouncycastle.cert.X509CertificateHolder;
import org.bouncycastle.cert.jcajce.JcaCertStore;
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter;
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder;
import org.bouncycastle.cms.CMSProcessableByteArray;
import org.bouncycastle.cms.CMSSignedData;
import org.bouncycastle.cms.CMSSignedDataGenerator;
import org.bouncycastle.cms.SignerInformation;
import org.bouncycastle.cms.jcajce.JcaSimpleSignerInfoGeneratorBuilder;
import org.bouncycastle.jce.provider.BouncyCastleProvider;
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder;
import org.bouncycastle.operator.jcajce.JcaDigestCalculatorProviderBuilder;
import org.bouncycastle.tsp.TSPAlgorithms;
import org.bouncycastle.tsp.TimeStampRequest;
import org.bouncycastle.tsp.TimeStampRequestGenerator;
import org.bouncycastle.tsp.TimeStampToken;
import org.bouncycastle.tsp.TimeStampTokenGenerator;
import org.junit.Test;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.time.Duration;
import java.time.Instant;
import java.util.Date;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;

/** C-3 / F-7 (what a signer certificate is for) and C-43 (judged at a validated timestamp). */
public final class PdfSignatureTrustTest {
    private static final BouncyCastleProvider BC = new BouncyCastleProvider();
    private static final AtomicLong SERIAL = new AtomicLong(1);
    private static final Instant NOW = Instant.parse("2026-12-17T00:00:00Z");
    private static final String DOCUMENT_SIGNING = "1.3.6.1.5.5.7.3.36";

    @Test public void userAddedCasAreNeverTrustAnchors() {
        assertTrue(PdfSignatureVerifier.isSystemAnchorAlias("system:1a2b3c4d.0"));
        assertFalse(PdfSignatureVerifier.isSystemAnchorAlias("user:1a2b3c4d.0"));
        assertFalse(PdfSignatureVerifier.isSystemAnchorAlias(null));
    }

    @Test public void onlyCertificatesIssuedForSigningDocumentsAreTrusted() throws Exception {
        Authority root = root();
        assertEquals(PdfSignatureReport.Trust.TRUSTED,
                trust(root, leaf(root, KeyUsage.digitalSignature, null)));
        assertEquals(PdfSignatureReport.Trust.TRUSTED,
                trust(root, leaf(root, KeyUsage.nonRepudiation, null)));
        assertEquals(PdfSignatureReport.Trust.TRUSTED,
                trust(root, leaf(root, KeyUsage.digitalSignature, KeyPurposeId.id_kp_emailProtection)));
        assertEquals(PdfSignatureReport.Trust.TRUSTED, trust(root, leaf(root,
                KeyUsage.digitalSignature, KeyPurposeId.getInstance(new ASN1ObjectIdentifier(DOCUMENT_SIGNING)))));
        assertEquals(PdfSignatureReport.Trust.TRUSTED, trust(root, leaf(root,
                KeyUsage.digitalSignature, KeyPurposeId.anyExtendedKeyUsage)));
        assertEquals(PdfSignatureReport.Trust.TRUSTED, trust(root, leaf(root, KeyUsage.digitalSignature,
                KeyPurposeId.getInstance(new ASN1ObjectIdentifier("1.2.840.113583.1.1.5")))));
        assertEquals(PdfSignatureReport.Trust.TRUSTED, trust(root, leaf(root, KeyUsage.digitalSignature,
                KeyPurposeId.getInstance(new ASN1ObjectIdentifier("1.3.6.1.4.1.311.10.3.12")))));

        // A website's TLS certificate chains to the same roots but is not for signing documents.
        assertEquals(PdfSignatureReport.Trust.UNTRUSTED, trust(root, leaf(root,
                KeyUsage.digitalSignature | KeyUsage.keyEncipherment,
                KeyPurposeId.id_kp_serverAuth, KeyPurposeId.id_kp_clientAuth)));
        assertEquals(PdfSignatureReport.Trust.UNTRUSTED,
                trust(root, leaf(root, KeyUsage.keyEncipherment, null)));
        assertEquals(PdfSignatureReport.Trust.UNTRUSTED,
                trust(root, leaf(root, KeyUsage.digitalSignature, KeyPurposeId.id_kp_timeStamping)));
    }

    @Test public void aValidatedTimestampIsTheTimeAnExpiredSignerIsJudgedAt() throws Exception {
        Authority root = root();
        Instant signedAt = NOW.minus(Duration.ofDays(30));
        // eSign-style: valid for a few minutes around signing, long expired today.
        Authority signer = issue(root, "CN=Short-lived signer", signedAt.minusSeconds(600),
                signedAt.plusSeconds(600), KeyUsage.digitalSignature | KeyUsage.nonRepudiation,
                false, false);
        Authority tsa = issue(root, "CN=Timestamp authority", signedAt.minus(Duration.ofDays(365)),
                NOW.plus(Duration.ofDays(365)), KeyUsage.digitalSignature, false, true);
        PdfSignatureVerifier.TrustEvaluator tsaTrust = (leaf, chain, at) ->
                PdfSignatureVerifier.evaluateTrust(leaf, chain, at, List.of(root.certificate), false,
                        PdfSignatureVerifier.Purpose.TIME_STAMPING);

        SignerInformation stamped = timestamped(signer, tsa, signedAt, null);
        PdfSignatureVerifier.Timestamp timestamp = PdfSignatureVerifier.timestamp(stamped, tsaTrust, NOW);
        assertEquals(PdfSignatureReport.TimestampLtv.VALID, timestamp.status);
        assertEquals(signedAt, timestamp.time);
        assertEquals(PdfSignatureReport.Trust.TRUSTED, PdfSignatureVerifier.evaluateTrust(
                signer.certificate, List.of(signer.certificate), timestamp.time,
                List.of(root.certificate), false));
        assertEquals(PdfSignatureReport.Trust.UNTRUSTED, PdfSignatureVerifier.evaluateTrust(
                signer.certificate, List.of(signer.certificate), NOW, List.of(root.certificate), false));

        // No token: judged as of now.
        PdfSignatureVerifier.Timestamp absent = PdfSignatureVerifier.timestamp(
                plainSignature(signer), tsaTrust, NOW);
        assertNull(absent.status);
        assertNull(absent.time);

        // A TSA this device does not trust is present, not validated, and gives no time.
        PdfSignatureVerifier.Timestamp untrusted = PdfSignatureVerifier.timestamp(stamped,
                (leaf, chain, at) -> PdfSignatureReport.Trust.UNTRUSTED, NOW);
        assertEquals(PdfSignatureReport.TimestampLtv.PRESENT_NOT_VERIFIED, untrusted.status);
        assertNull(untrusted.time);

        // A token over some other signature value is invalid.
        PdfSignatureVerifier.Timestamp foreign = PdfSignatureVerifier.timestamp(
                timestamped(signer, tsa, signedAt, "another signature".getBytes(StandardCharsets.UTF_8)),
                tsaTrust, NOW);
        assertEquals(PdfSignatureReport.TimestampLtv.INVALID, foreign.status);
        assertNull(foreign.time);

        // A token dated after the check is invalid.
        PdfSignatureVerifier.Timestamp future = PdfSignatureVerifier.timestamp(
                timestamped(signer, tsa, NOW.plus(Duration.ofDays(1)), null), tsaTrust, NOW);
        assertEquals(PdfSignatureReport.TimestampLtv.INVALID, future.status);

        // A signer certificate cannot stand in for a timestamp authority, nor the reverse.
        assertFalse(PdfSignatureVerifier.allowedFor(signer.certificate,
                PdfSignatureVerifier.Purpose.TIME_STAMPING));
        assertEquals(PdfSignatureReport.Trust.UNTRUSTED, tsaTrust.evaluate(signer.certificate,
                List.of(signer.certificate), signedAt));
        assertFalse(PdfSignatureVerifier.allowedFor(tsa.certificate,
                PdfSignatureVerifier.Purpose.DOCUMENT_SIGNING));
    }

    private static PdfSignatureReport.Trust trust(Authority root, Authority leaf) {
        return PdfSignatureVerifier.evaluateTrust(leaf.certificate, List.of(leaf.certificate), NOW,
                List.of(root.certificate), false);
    }

    private static SignerInformation plainSignature(Authority signer) throws Exception {
        CMSSignedDataGenerator generator = new CMSSignedDataGenerator();
        generator.addSignerInfoGenerator(new JcaSimpleSignerInfoGeneratorBuilder().setProvider(BC)
                .build("SHA256withRSA", signer.keys.getPrivate(), signer.certificate));
        generator.addCertificates(new JcaCertStore(List.of(signer.certificate)));
        CMSSignedData data = generator.generate(
                new CMSProcessableByteArray("document bytes".getBytes(StandardCharsets.UTF_8)), false);
        return data.getSignerInfos().getSigners().iterator().next();
    }

    /** A signature with an RFC 3161 token over its value (or over {@code imprintSource}). */
    private static SignerInformation timestamped(Authority signer, Authority tsa, Instant genTime,
            byte[] imprintSource) throws Exception {
        SignerInformation plain = plainSignature(signer);
        byte[] imprint = MessageDigest.getInstance("SHA-256")
                .digest(imprintSource == null ? plain.getSignature() : imprintSource);
        TimeStampRequestGenerator requests = new TimeStampRequestGenerator();
        requests.setCertReq(true);
        TimeStampRequest request = requests.generate(TSPAlgorithms.SHA256, imprint);
        TimeStampTokenGenerator generator = new TimeStampTokenGenerator(
                new JcaSimpleSignerInfoGeneratorBuilder().setProvider(BC)
                        .build("SHA256withRSA", tsa.keys.getPrivate(), tsa.certificate),
                new JcaDigestCalculatorProviderBuilder().setProvider(BC).build()
                        .get(new org.bouncycastle.asn1.x509.AlgorithmIdentifier(
                                org.bouncycastle.asn1.oiw.OIWObjectIdentifiers.idSHA1)),
                new ASN1ObjectIdentifier("1.2.3.4"));
        generator.addCertificates(new JcaCertStore(List.of(tsa.certificate)));
        TimeStampToken token = generator.generate(request, BigInteger.valueOf(SERIAL.incrementAndGet()),
                Date.from(genTime));
        Attribute attribute = new Attribute(PKCSObjectIdentifiers.id_aa_signatureTimeStampToken,
                new DERSet(token.toCMSSignedData().toASN1Structure()));
        return SignerInformation.replaceUnsignedAttributes(plain,
                new AttributeTable(attribute));
    }

    private static Authority root() throws Exception {
        return issue(null, "CN=PDF Chef test root", NOW.minus(Duration.ofDays(3650)),
                NOW.plus(Duration.ofDays(3650)), KeyUsage.keyCertSign | KeyUsage.cRLSign, true, false);
    }

    private static Authority leaf(Authority root, int keyUsage, KeyPurposeId... purposes)
            throws Exception {
        KeyPurposeId[] usages = purposes == null || (purposes.length == 1 && purposes[0] == null)
                ? null : purposes;
        KeyPair keys = keys();
        JcaX509v3CertificateBuilder builder = new JcaX509v3CertificateBuilder(
                new X500Name(root.certificate.getSubjectX500Principal().getName()),
                BigInteger.valueOf(SERIAL.incrementAndGet()), Date.from(NOW.minus(Duration.ofDays(1))),
                Date.from(NOW.plus(Duration.ofDays(365))), new X500Name("CN=Leaf"), keys.getPublic());
        builder.addExtension(Extension.keyUsage, true, new KeyUsage(keyUsage));
        if (usages != null) builder.addExtension(Extension.extendedKeyUsage, false, new ExtendedKeyUsage(usages));
        return new Authority(keys, sign(builder, root.keys));
    }

    private static Authority issue(Authority issuer, String subject, Instant from, Instant to,
            int keyUsage, boolean ca, boolean timeStamping) throws Exception {
        KeyPair keys = keys();
        X500Name subjectName = new X500Name(subject);
        X500Name issuerName = issuer == null ? subjectName
                : new X500Name(issuer.certificate.getSubjectX500Principal().getName());
        JcaX509v3CertificateBuilder builder = new JcaX509v3CertificateBuilder(issuerName,
                BigInteger.valueOf(SERIAL.incrementAndGet()), Date.from(from), Date.from(to),
                subjectName, keys.getPublic());
        builder.addExtension(Extension.keyUsage, true, new KeyUsage(keyUsage));
        if (ca) builder.addExtension(Extension.basicConstraints, true, new BasicConstraints(true));
        if (timeStamping) {
            builder.addExtension(Extension.extendedKeyUsage, true,
                    new ExtendedKeyUsage(KeyPurposeId.id_kp_timeStamping));
        }
        return new Authority(keys, sign(builder, issuer == null ? keys : issuer.keys));
    }

    private static X509Certificate sign(JcaX509v3CertificateBuilder builder, KeyPair issuer)
            throws Exception {
        X509CertificateHolder holder = builder.build(new JcaContentSignerBuilder("SHA256withRSA")
                .setProvider(BC).build(issuer.getPrivate()));
        return new JcaX509CertificateConverter().setProvider(BC).getCertificate(holder);
    }

    private static KeyPair keys() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        return generator.generateKeyPair();
    }

    private static final class Authority {
        final KeyPair keys;
        final X509Certificate certificate;

        Authority(KeyPair keys, X509Certificate certificate) {
            this.keys = keys;
            this.certificate = certificate;
        }
    }
}
