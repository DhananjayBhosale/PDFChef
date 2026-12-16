# T913 — Google Play release authority

Date: 2026-08-30

## Verdict

The two authoritative Google Play identity facts are now verified read-only for the correct application:

- Play title: `PDF Chef: Tools & Reader`
- Package: `com.dhananjaytech.pdfchef`
- Highest visible active/testing versionCode: **20**
- Current production: **20 / 2.2.3**, full rollout
- Play App Signing and upload certificate SHA-256: see `android/AGENTS.local.md` (local, not in Git)

The certificates are separate and were separately labeled by Play Console. They must never be substituted for one another.

## Version boundary

- Strictly higher than the current Play maximum 20: minimum **21**.
- The known local Kotlin/debug predecessor is already versionCode 21.
- Therefore a candidate intended to pass both a normal local install-over-v21 matrix and a Play update must use at least **versionCode 22**.

This task did not edit or apply a versionCode. It only freezes the authoritative boundary.

## Read-only evidence

Google Chrome opened one task tab on the PDF Chef release overview. The page confirmed the exact PDF Chef title and package.

Production was **20 / 2.2.3**, available on Google Play at full rollout. The testing tracks were on lower versionCodes. The app-bundle list showed active versionCode 20 first, followed by lower inactive versions.

The App signing page showed an `App signing key` in use for 100% of the install base, with Digital Asset Links for `com.dhananjaytech.pdfchef`, and a distinct `Upload key certificate`. The track list and both fingerprints are in `android/AGENTS.local.md` (local, not in Git).

Machine-readable evidence: `output/t913-play-release-authority/play-release-authority.json`.

## Safety boundary

- No Play form was submitted.
- No release, upload, track, rollout, key, certificate, or account state changed.
- No credential, private key, password, alias, account identity, or unrelated app data was recorded.
- One task tab was opened and closed.
- No other browser tab was claimed, navigated, or changed.
- No emulator, physical device, build, signing command, or Kotlin-reference mutation was used.

## Next safe action

T914 may update only the Capacitor Android release metadata to the accepted migration floor `versionCode 22` and the compatibility release name, then rebuild unsigned/debug artifacts for local controlled upgrade testing. Signing and Play upload remain separate approval-gated tasks.

`SIGNING_UPDATE_COMPATIBILITY: NOT YET PASSED`

`PLAY_INTERNAL_UPGRADE: NOT CHECKED`

`PRODUCTION_RELEASE_READY: NO`

`full_outcome_complete: false`
