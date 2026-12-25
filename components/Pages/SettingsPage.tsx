import { LocalizedError, localizeError, nativeDocumentMessage } from '../../services/i18n/errors.ts';
import { t, formatDate, setLocalePreference } from '../../services/i18n/core.ts';
import { locales, type LocalePreference } from '../../services/i18n/locales.ts';
import { useI18n } from '../../services/i18n/react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, ExternalLink } from 'lucide-react';
import { announceRecordsChanged, getWorkspaceSettings, updateWorkspaceSettings, type WorkspaceSettings } from '../../services/workspace';
import { TabHeader } from '../Layout/AppShell';
import { Button, ConfirmSheet, SegmentedControl, StatusLine, Switch, cx } from '../UI/Primitives';
import { formatBytes } from '../UI/format';
import { ClampedNumberInput } from '../UI/ClampedNumberInput';
import { useMonetization } from '../../hooks/useMonetization';
import { useSupport } from '../../hooks/useSupport';
import { SupportChoices, SupporterCard } from '../UI/SupportPDFChef';
import { isSupportOffered } from '../../services/supportPrompt';
import {
  TEXT_SCALE_LABELS,
  useAppearance,
  type TextScale,
  type ThemePreference,
  type ThemeSyncState,
} from '../../hooks/useAppearance';
import {
  knownSpaceSaved,
  useApplicationMetadata,
  useRecentRecords,
  useStorageInformation,
  useWorkspacePlatform,
} from '../../hooks/useWorkspaceRuntime';
import { forgetToolSettings } from '../../services/toolSettings';
import { siteVersionSwitchAvailable, siteVersionUrl, type SiteVersion } from '../../services/siteVersion';
import { isDetectorStored, removeDetector, STORED_DETECTOR_BYTES } from '../../services/formFieldModelStore';
import { SIGNATURES_CHANGED_EVENT, clearSavedSignatures, listSavedSignatures } from '../../services/signatureLibrary';

/* -------------------------------------------------------------- Group --- */

const Group: React.FC<{
  title: string;
  children: React.ReactNode;
}> = ({ title, children }) => { useI18n(); return (
  <section className="mt-5 first:mt-1">
    <h2 className="type-caption px-4 pb-1 uppercase tracking-[0.08em] text-[var(--text-tertiary)]">{title}</h2>
    <div className="divide-y divide-[var(--border-hairline)] rounded-[var(--radius-panel)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-4">
      {children}
    </div>
  </section>
); };

const Row: React.FC<{ label?: string; detail?: string; children?: React.ReactNode; stacked?: boolean }> = ({
  label,
  detail,
  children,
  stacked = false,
}) => { useI18n(); return (
  <div className={cx('py-2.5', stacked ? 'space-y-2' : 'flex flex-wrap items-center justify-between gap-3')}>
    <div className={cx('min-w-0', !label && !detail && 'hidden')}>
      {label && <p className="font-semibold text-[var(--text-primary)]">{label}</p>}
      {detail && <p className="type-footnote mt-0.5 max-w-measure text-[var(--text-secondary)]">{detail}</p>}
    </div>
    {children}
  </div>
); };

/* --------------------------------------------------------------- Page --- */

const THEME_OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string }> = [
  { value: 'system', get label() { return t("settings-page.system.6725e7"); } },
  { value: 'light', get label() { return t("settings-page.light.dbcd5e"); } },
  { value: 'dark', get label() { return t("settings-page.dark.60acc5"); } },
];

const TEXT_SCALE_OPTIONS: ReadonlyArray<{ value: TextScale; label: string }> = (
  ['small', 'default', 'large', 'larger'] as const
).map((value) => ({ value, get label() { return TEXT_SCALE_LABELS[value]; } }));

/**
 * What the Theme row says while a choice is being written to the device this
 * app shares with its older self.
 *
 * Fixed sentences about the person's own setting. The device's modes, messages
 * and storage are its business, and none of them are repeated here. Nothing
 * claims a save before the device has confirmed one, and a refused write says
 * what is in use instead so the control can simply be pressed again.
 */
const THEME_SYNC_FEEDBACK: Record<
  ThemeSyncState,
  { tone: 'info' | 'success' | 'caution' | 'danger'; message: string } | null
> = {
  idle: null,
  saving: { tone: 'info', get message() { return t("settings-page.saving.your.theme.on.this.device.f29331"); } },
  saved: { tone: 'success', get message() { return t("settings-page.theme.saved.on.this.device.731eca"); } },
  imported: { tone: 'success', get message() { return t("settings-page.theme.brought.over.from.your.earlier.pdf.0ee1f6"); } },
  failed: {
    tone: 'danger',
    get message() { return t("settings-page.your.theme.could.not.be.saved.on.7be204"); },
  },
  unsaved: {
    tone: 'caution',
    get message() { return t("settings-page.your.theme.is.in.use.now.but.6cae66"); },
  },
};

// Pages opened from here say "Settings" on their Back control, since that is where it goes.
const BACK_TO_SETTINGS = { from: '/settings' };

// The count reuses the home screen's sentence, which already reads "1 full job left" in every
// language. A sentence ending in "。" needs no space before the next one.
const freeJobsDetail = (remaining: number): string => {
  const count = t("dashboard.full.job.left.in.this.7.day.252761", { v0: remaining, count: remaining });
  return `${count}${/[。！？]$/u.test(count) ? '' : ' '}${t("settings-page.processing.stays.unlimited.later.results.643d0a")}`;
};

export const SettingsPage: React.FC = () => {
  const { preference } = useI18n();
  const [changingLanguage, setChangingLanguage] = useState(false);
  const { theme, setTheme, themeSync, textScale, setTextScale, resetAppearance } = useAppearance();
  const themeFeedback = THEME_SYNC_FEEDBACK[themeSync];
  const platform = useWorkspacePlatform();
  const monetization = useMonetization();
  const support = useSupport();
  const { state: recentState, refresh } = useRecentRecords();
  const storage = useStorageInformation();
  const metadata = useApplicationMetadata();

  const [settings, setSettings] = useState<WorkspaceSettings>(() => getWorkspaceSettings());
  const [confirm, setConfirm] = useState<'history' | 'reset' | 'detector' | 'signatures' | null>(null);
  // Signatures kept for Sign PDF on this device (services/signatureLibrary.ts): shown and deletable here too.
  // null: they could not be read. The row stays, without a count, so they can still be deleted.
  const [savedSignatures, setSavedSignatures] = useState<number | null>(0);
  useEffect(() => {
    const read = () => { void listSavedSignatures().then((items) => setSavedSignatures(items.length), () => setSavedSignatures(null)); };
    read();
    window.addEventListener(SIGNATURES_CHANGED_EVENT, read);
    return () => window.removeEventListener(SIGNATURES_CHANGED_EVENT, read);
  }, []);
  // Make Fillable's field detector, when it is on the device (services/formFieldModelStore.ts).
  const [detectorStored, setDetectorStored] = useState(false);
  useEffect(() => { void isDetectorStored().then(setDetectorStored, () => setDetectorStored(false)); }, []);
  const [notice, setNotice] = useState('');
  // A purchase or restore in progress: its button spins and the others wait, as on the Pro sheet (review N-24).
  const [busyProduct, setBusyProduct] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [problem, setProblem] = useState('');

  const save = useCallback((patch: Partial<WorkspaceSettings>) => {
    setSettings(updateWorkspaceSettings(patch));
  }, []);
  // A change made in another tab of the app shows here too (round 5, desktop-11).
  useEffect(() => {
    const follow = () => setSettings(getWorkspaceSettings());
    window.addEventListener('pdfchef:settings-changed', follow);
    return () => window.removeEventListener('pdfchef:settings-changed', follow);
  }, []);

  const records = recentState.status === 'ready' ? recentState.value : [];
  const savings = useMemo(() => knownSpaceSaved(records), [records]);
  const retainedBytes = useMemo(
    () => records.reduce((total, record) => total + (record.document?.sizeBytes ?? 0), 0),
    [records],
  );

  return (
    <>
      <TabHeader title={t("settings-page.settings.74a883")} />

      <div className="mx-auto max-w-4xl px-4 pb-6 md:px-8">
        {(notice || problem) && (
          <div role="status" aria-live="polite" className="mb-2">
            <StatusLine tone={problem ? 'danger' : 'success'}>{problem || notice}</StatusLine>
          </div>
        )}

        {/* Support comes first: it was below Large documents, where few people scrolled to it
            (owner, 21 Dec 2026). A supporter sees only a small thank-you strip, no heading and no
            buttons; Monthly and Yearly are managed in Google Play's own subscriptions. */}
        {support.state && support.state.supporter !== 'none' && (
          <div className="mt-1"><SupporterCard supporter={support.state.supporter} /></div>
        )}
        {support.state && support.state.supporter === 'none' && isSupportOffered(support.state) && (
          <Group title={t("support.support.pdf.chef.3b92ab")}>
            {/* Only the plans and one short line (owner, 21 Dec 2026: "too much text"). */}
            <Row stacked>
              <SupportChoices />
            </Row>
          </Group>
        )}

        {siteVersionSwitchAvailable() && (
          <Group title={t('siteVersion.title')}>
            <Row stacked>
              <SegmentedControl<SiteVersion>
                label={t('siteVersion.title')}
                value="new"
                options={[{ value: 'old', label: t('siteVersion.old') }, { value: 'new', label: t('siteVersion.new') }]}
                onChange={(next) => { if (next === 'old') window.location.assign(siteVersionUrl('old', '/')); }}
              />
            </Row>
          </Group>
        )}

        <Group title={t('settings.language')}>
          <Row stacked>
            <label className="sr-only" htmlFor="app-language">{t('settings.language')}</label>
            <select id="app-language" className="chef-field" value={preference}
              disabled={changingLanguage} onChange={(event) => {
                const next = event.target.value as LocalePreference;
                setChangingLanguage(true);
                void setLocalePreference(next).catch(() => setProblem(t('settings.languageUnavailable')))
                  .finally(() => setChangingLanguage(false));
              }}>
              <option value="system">{t('settings.systemLanguage')}</option>
              {locales.map(([value, name, , , dir]) => <option key={value} value={value} lang={value} dir={dir}>{name}</option>)}
            </select>
          </Row>
        </Group>

        {monetization.available && (
          <Group title={t("settings-page.access.ec5ba0")}>
            <Row
              label={monetization.access?.unlocked ? t("settings-page.pro.access.active.ff802b") : t("settings-page.free.full.jobs.fbcf6a")}
              detail={monetization.access?.unlocked
                ? monetization.access.monthlyActive
                  ? t("settings-page.pro.monthly.renews.automatically.until.cancelled.in.f0d32b")
                  : t("settings-page.pro.lifetime.is.a.one.time.purchase.ff132b")
                : freeJobsDetail(monetization.freeRemaining ?? 0)}
              stacked
            >
              <div className="flex flex-wrap gap-2">
                {(monetization.products.length > 0 ? monetization.products : []).map(product => (
                  <Button
                    key={product.productId}
                    tone={product.kind === 'lifetime' ? 'primary' : 'secondary'}
                    busy={monetization.loading || busyProduct === product.productId}
                    disabled={Boolean(monetization.access?.unlocked) || busyProduct !== null || restoring}
                    onClick={() => {
                      setNotice('');
                      setProblem('');
                      setBusyProduct(product.productId);
                      void monetization.purchase(product.productId)
                        .then(result => {
                          setNotice(result.status === 'pending'
                            ? t("settings-page.purchase.is.pending.apple.approval.63a4ca")
                            : result.status === 'cancelled'
                              ? t("settings-page.purchase.cancelled.no.charge.was.made.c6979a")
                              : t("settings-page.pro.access.is.active.194781"));
                        })
                        .catch(caught => setProblem(caught instanceof Error ? localizeError(caught) : t("settings-page.purchase.could.not.be.completed.7dc3ee")))
                        .finally(() => setBusyProduct(null));
                    }}
                  >
                    {product.kind === 'lifetime'
                      ? t("settings-page.pro.lifetime.one.time.b6975d", { v0: product.displayPrice })
                      : t("settings-page.pro.monthly.month.e6188f", { v0: product.displayPrice })}
                  </Button>
                ))}
                {monetization.products.length === 0 && (
                  <Button tone="primary" onClick={monetization.showPaywall}>{t("settings-page.unlock.pro.3d173f")}</Button>
                )}
              </div>
            </Row>
            {monetization.freeResetDate && !monetization.access?.unlocked && (
              <Row label={t("settings-page.allowance.resets.e4b4bb")}>
                <span className="chef-settings-value type-footnote tabular text-end text-[var(--text-secondary)]">
                  {formatDate(new Date(monetization.freeResetDate), { day: 'numeric', month: 'short', year: 'numeric' })}
                </span>
              </Row>
            )}
            <Row stacked>
              {/* Two rows, the purchase buttons and then the two links, all with the same side
                  padding, so their left edges line up and Terms never parts from Privacy
                  (fix round 2 Dec 2026, item 11). */}
              <div className="flex flex-col items-start gap-2">
                <div className="flex flex-wrap gap-2">
                  <Button tone="quiet" busy={restoring} disabled={busyProduct !== null} onClick={() => {
                    setNotice('');
                    setProblem('');
                    setRestoring(true);
                    void monetization.restore()
                      .then(access => setNotice(access.unlocked ? t("settings-page.your.pro.access.has.been.restored.ff4ea5") : t("settings-page.no.previous.pro.purchase.was.found.d53b6c")))
                      .catch(caught => setProblem(caught instanceof Error ? localizeError(caught) : t("settings-page.restore.could.not.be.completed.ccc989")))
                      .finally(() => setRestoring(false));
                  }}>{t("settings-page.restore.purchases.c63999")}</Button>
                  {/* Always open: a subscription in billing retry is not "active" here, and its owner
                      still has to reach Apple's page to fix or cancel it (review N-24). */}
                  <Button tone="quiet" onClick={() => void monetization.manageSubscriptions()}>{t("settings-page.manage.subscription.9041c6")}</Button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Link to="/terms" state={BACK_TO_SETTINGS} className="chef-pressable chef-target inline-flex items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold text-[var(--accent-text)] underline underline-offset-2">{t("settings-page.terms.ede548")}</Link>
                  <Link to="/privacy" state={BACK_TO_SETTINGS} className="chef-pressable chef-target inline-flex items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold text-[var(--accent-text)] underline underline-offset-2">{t("settings-page.privacy.54a57c")}</Link>
                </div>
              </div>
            </Row>
          </Group>
        )}

        <Group title={t("settings-page.appearance.3907fa")}>
          <Row label={t("settings-page.theme.efb52e")} stacked>
            <SegmentedControl label={t("settings-page.theme.efb52e")} value={theme} options={THEME_OPTIONS} onChange={setTheme} columns={3} />
            {/* The answer belongs to the control that asked the question, so it
                sits in this row, in flow, at the width of the choice above it.
                A floating notice for a setting would land far from the setting
                and outlive the screen it belongs to. The control stays live
                throughout: a refused write is a reason to press again, not a
                reason to be locked out. */}
            {themeFeedback && (
              <div role="status" aria-live="polite" className="chef-enter">
                <StatusLine tone={themeFeedback.tone}>{themeFeedback.message}</StatusLine>
              </div>
            )}
          </Row>
          <Row label={t("settings-page.text.size.d68761")} stacked>
            {/* Four options hold one row only while each still fits a quarter
                of it. At Largest a 360px phone leaves about 57px of content per
                cell and "Compact" and "Default" are single unbreakable words
                wider than that, so a fixed four-up ran them into each other.

                Past Default the strip hands over to the rem-basis wrap. Four
                is an even number and reflows evenly: a 6.5rem basis fits two
                per row and never three, so the control becomes 2x2 with every
                cell filled and the reading order intact. A three-up would
                strand the fourth option alone in a half-empty row, which is
                arbitrary where 2x2 is not. Because the basis is in rem it keeps
                degrading in step with the text — at a system scale past this
                one it settles into a single column rather than colliding.

                Compact and Default keep the fixed four-up exactly as it was. */}
            <SegmentedControl
              label={t("settings-page.text.size.d68761")}
              value={textScale}
              options={TEXT_SCALE_OPTIONS}
              onChange={setTextScale}
              // A wide font (Monospace) cannot fit four labels in a row either (review F-29).
              columns={(textScale === 'small' || textScale === 'default') && settings.interfaceFont !== 'monospace' ? 4 : undefined}
            />
          </Row>
          <Row label={t("settings-page.interface.font.ad55b7")} stacked>
            <label htmlFor="interface-font" className="sr-only">{t("settings-page.interface.font.ad55b7")}</label>
            <select
              id="interface-font"
              className="chef-field"
              value={settings.interfaceFont}
              onChange={(event) => save({ interfaceFont: event.target.value as WorkspaceSettings['interfaceFont'] })}
            >
              <option value="inter">{t("settings-page.inter.30a4a5")}</option>
              <option value="system">{t("settings-page.system.6725e7")}</option>
              <option value="manrope">{t("settings-page.manrope.dfdf60")}</option>
              <option value="noto-sans">{t("settings-page.noto.sans.e42550")}</option>
              <option value="serif">{t("settings-page.serif.1b5e74")}</option>
              <option value="monospace">{t("settings-page.monospace.64c223")}</option>
            </select>
          </Row>
        </Group>

        {savings.known > 0 && (
          <Group title={t("settings-page.space.saved.12824d")}>
            <Row label={formatBytes(savings.bytes)} />
          </Group>
        )}

        <Group title={t("settings-page.documents.and.history.42a2ea")}>
          {/* The two labels name different things outright, so neither needs a
              line under it explaining that it is not the other one. */}
          <Switch
            label={t("settings-page.keep.results.in.recent.bf522d")}
            checked={settings.keepLocalHistory}
            onChange={(keepLocalHistory) => save({ keepLocalHistory })}
          />
          {platform.capabilities.automaticExternalExport !== false && (
            <Switch
              label={t("settings-page.download.automatically.when.a.job.finishes.dcf3b4")}
              checked={settings.autoDownload}
              onChange={(autoDownload) => save({ autoDownload })}
            />
          )}
          {/* Where it belongs: under the storage it is about, as a plain grey line, not an amber warning
              under Reset (ui14 PDF-F-039). */}
          <Row label={t("settings-page.storage.used.19fc4d")} detail={platform.capabilities.durableDocuments ? undefined : t("settings-page.clearing.this.browser.rsquo.s.data.will.2c0a4f")}>
            <span className="chef-settings-value type-footnote tabular text-end text-[var(--text-secondary)]">
              {storage.status === 'loading'
                ? t("settings-page.reading.874bfa")
                : storage.status === 'error'
                  ? storage.message
                  : storage.value
                    ? t("settings-page.used.c41135", { v0: formatBytes(storage.value.retainedBytes), v1: storage.value.availableBytes !== null
                          ? t('settings.availableBytes', { size: formatBytes(storage.value.availableBytes) })
                          : '' })
                    : t("settings-page.about.used.f25d44", { v0: formatBytes(retainedBytes) })}
            </span>
          </Row>
          <Row
            label={t("settings-page.clear.recent.36f2b8")}
            detail={t("settings-page..24a420", { count: records.length })}
          >
            <Button tone="destructive" disabled={records.length === 0} onClick={() => setConfirm('history')}>{t("settings-page.clear.83b12c")}</Button>
          </Row>
          {detectorStored && (
            <Row label={t('settings-page.fieldDetector')} detail={t('settings-page.fieldDetector.stored', { size: formatBytes(STORED_DETECTOR_BYTES) })}>
              <Button tone="destructive" onClick={() => setConfirm('detector')}>{t('settings-page.fieldDetector.remove')}</Button>
            </Row>
          )}
          {savedSignatures !== 0 && (
            <Row label={t('settings-page.savedSignatures')} detail={savedSignatures === null ? undefined : t('settings-page.savedSignatures.count', { count: savedSignatures })}>
              <Button tone="destructive" onClick={() => setConfirm('signatures')}>{t('settings-page.savedSignatures.delete')}</Button>
            </Row>
          )}
        </Group>

        <Group title={t("settings-page.large.documents.767508")}>
          <Switch
            label={t("settings-page.warn.before.a.heavy.job.672c20")}
            checked={settings.confirmLargeJobs}
            onChange={(confirmLargeJobs) => save({ confirmLargeJobs })}
          />
          <Row label={t("settings-page.warn.above.0f9d77")} stacked={false}>
            <span className="flex items-center gap-2">
              <label htmlFor="large-threshold" className="sr-only">{t("settings-page.large.document.warning.threshold.in.megabytes.79cc16")}</label>
              {/* Typed values apply when in range and are clamped when the box is left,
                  so 0 becomes 20 instead of jumping back to 80 (r4 mobile-12d). */}
              <ClampedNumberInput
                id="large-threshold"
                inputMode="numeric"
                min={20}
                max={500}
                step={10}
                disabled={!settings.confirmLargeJobs}
                value={settings.largeFileWarningMb}
                onCommit={(largeFileWarningMb) => save({ largeFileWarningMb })}
                className="chef-field tabular w-24 disabled:opacity-55"
              />
              <span className="text-[var(--text-secondary)]">{t("settings-page.mb.1d09f6")}</span>
            </span>
          </Row>
        </Group>

        <Group title={t("settings-page.about.4efca0")}>
          <Row label="PDF Chef">
            <span className="chef-settings-value type-footnote tabular text-end text-[var(--text-secondary)]">
              {metadata.status === 'loading'
                ? t("settings-page.reading.version.8693f6")
                : metadata.status === 'error'
                  ? metadata.message
                  : metadata.value
                    ? t("settings-page.version.bd0f7d", { v0: metadata.value.version, v1: metadata.value.build ? ` (${metadata.value.build})` : '' })
                    : t("settings-page.version.unavailable.c0a7f6")}
            </span>
          </Row>
          {/* One pattern for every page to open, the Home rows' one: chevron rows in this card, and the
              external-link icon for the one that leaves the app (ui14 PDF-F-037). */}
          <div className="py-0.5">
            <Link
              to="/help" state={BACK_TO_SETTINGS}
              className="chef-pressable chef-target flex w-full items-center justify-between gap-3 rounded-[var(--radius-control)] font-semibold text-[var(--text-primary)]"
            >
              {t("settings-page.help.b79cac")}
              <ChevronRight aria-hidden size={18} className="shrink-0 text-[var(--text-secondary)] rtl:rotate-180" />
            </Link>
          </div>
          <div className="py-0.5">
            <Link
              to="/privacy" state={BACK_TO_SETTINGS}
              className="chef-pressable chef-target flex w-full items-center justify-between gap-3 rounded-[var(--radius-control)] font-semibold text-[var(--text-primary)]"
            >
              {t("settings-page.privacy.54a57c")}
              <ChevronRight aria-hidden size={18} className="shrink-0 text-[var(--text-secondary)] rtl:rotate-180" />
            </Link>
          </div>
          <div className="py-0.5">
            <Link
              to="/terms" state={BACK_TO_SETTINGS}
              className="chef-pressable chef-target flex w-full items-center justify-between gap-3 rounded-[var(--radius-control)] font-semibold text-[var(--text-primary)]"
            >
              {t("settings-page.terms.ede548")}
              <ChevronRight aria-hidden size={18} className="shrink-0 text-[var(--text-secondary)] rtl:rotate-180" />
            </Link>
          </div>
          <div className="py-0.5">
            <Link
              to="/licenses" state={BACK_TO_SETTINGS}
              className="chef-pressable chef-target flex w-full items-center justify-between gap-3 rounded-[var(--radius-control)] font-semibold text-[var(--text-primary)]"
            >
              {t("settings-page.open.source.licenses.c9f6d0")}
              <ChevronRight aria-hidden size={18} className="shrink-0 text-[var(--text-secondary)] rtl:rotate-180" />
            </Link>
          </div>
          <div className="py-0.5">
            <a
              href="https://github.com/DhananjayBhosale/PDFChef"
              target="_blank"
              rel="noreferrer"
              className="chef-pressable chef-target flex w-full items-center justify-between gap-3 rounded-[var(--radius-control)] font-semibold text-[var(--text-primary)]"
            >
              {t("settings-page.source.code.bf046c")}
              <ExternalLink aria-hidden size={18} className="shrink-0 text-[var(--text-secondary)]" />
            </a>
          </div>
        </Group>

        <Group title={t("settings-page.reset.daee76")}>
          <Row label={t("settings-page.reset.settings.d33a83")}>
            <Button onClick={() => setConfirm('reset')}>{t("settings-page.reset.daee76")}</Button>
          </Row>
        </Group>

      </div>

      <ConfirmSheet
        open={confirm === 'history'}
        title={t("settings-page.clear.recent.7b6aff")}
        description={t("settings-page.copies.saved.elsewhere.are.not.affected.1ed2fd")}
        confirmLabel={t("settings-page.clear.recent.36f2b8")}
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          // Clearing goes through the injected records port, and the confirmation
          // only appears once it has actually resolved. A failure says so instead
          // of reporting a deletion that did not happen.
          setNotice('');
          setProblem('');
          try {
            await platform.records.clearRecords();
            announceRecordsChanged();
            await refresh();
            setNotice(t("settings-page.recent.cleared.598fd2"));
          } catch (caught) {
            setProblem(
              // Any other error's own text is English and internal. Not "Nothing was removed": on a
              // phone the files are deleted one by one, and some may be gone.
              caught instanceof LocalizedError || nativeDocumentMessage(caught)
                ? localizeError(caught as Error)
                : t("recent-page.that.could.not.be.cleared.0a5d6f"),
            );
          } finally {
            setConfirm(null);
          }
        }}
      />

      <ConfirmSheet
        open={confirm === 'signatures'}
        title={t('settings-page.savedSignatures.confirmTitle')}
        description={t('settings-page.savedSignatures.confirmDescription')}
        confirmLabel={t('settings-page.savedSignatures.delete')}
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          setNotice('');
          setProblem('');
          try {
            await clearSavedSignatures();
            setNotice(t('settings-page.savedSignatures.deleted'));
          } catch {
            setProblem(t('settings-page.savedSignatures.deleteFailed'));
          } finally {
            setConfirm(null);
          }
        }}
      />

      <ConfirmSheet
        open={confirm === 'detector'}
        title={t('settings-page.fieldDetector.confirmTitle')}
        description={t('settings-page.fieldDetector.confirmDescription')}
        confirmLabel={t('settings-page.fieldDetector.remove')}
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          setNotice('');
          setProblem('');
          try {
            await removeDetector();
            setDetectorStored(await isDetectorStored());
            setNotice(t('settings-page.fieldDetector.removed'));
          } catch {
            setProblem(t('settings-page.fieldDetector.removeFailed'));
          } finally {
            setConfirm(null);
          }
        }}
      />

      {/* Reset changes settings the person deliberately chose, so it asks first
          like every other control here that cannot be undone. The description
          carries only what the title cannot: Recent is left alone. */}
      <ConfirmSheet
        open={confirm === 'reset'}
        title={t("settings-page.reset.settings.9d6440")}
        description={t("settings-page.your.results.in.recent.are.not.affected.c42e6a")}
        confirmLabel={t("settings-page.reset.settings.d33a83")}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setProblem('');
          resetAppearance();
          // Each tool's last settings go back to their starting values too (path to 9, item 5).
          forgetToolSettings();
          setSettings(
            updateWorkspaceSettings({
              autoDownload: true,
              keepLocalHistory: true,
              confirmLargeJobs: true,
              largeFileWarningMb: 80,
              interfaceFont: 'inter',
            }),
          );
          setNotice(t("settings-page.settings.reset.28f3ac"));
          setConfirm(null);
        }}
      />
    </>
  );
};
