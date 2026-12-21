import { t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import React, { useEffect, useState } from 'react';
import { Crown, Heart, Loader2 } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { useSupport } from '../../hooks/useSupport';
import { useApplicationMetadata } from '../../hooks/useWorkspaceRuntime';
import type { SupportPlan, SupportResult } from '../../services/platform/android/androidSupport';
import { markSupportPrompted, readFinishedJobs, readPromptedBuild, shouldOfferSupport } from '../../services/supportPrompt';
import { getWorkspaceSettings } from '../../services/workspace';
import { Badge, Button, Sheet, StatusLine } from './Primitives';

const resultMessage = (result: SupportResult): { tone: 'info' | 'success' | 'caution'; text: string } => {
  switch (result) {
    case 'supported': return { tone: 'success', text: t("support.thank.you.for.supporting.pdf.chef.c645eb") };
    case 'pending': return { tone: 'info', text: t("support.your.payment.is.pending.google.play.will.a6c050") };
    case 'cancelled': return { tone: 'info', text: t("support.no.payment.was.made.83f840") };
    default: return { tone: 'caution', text: t("support.google.play.could.not.take.the.payment.24ebe2") };
  }
};

// "Monthly · {v0}" → "Monthly": the part of the translated line before the price.
const planName = (key: 'support.monthly.755a07' | 'support.yearly.67e003' | 'support.lifetime.3a44a8') => {
  const mark = '\u2063';
  const [name] = t(key, { v0: mark }).split(mark);
  return name.replace(/[\u2066-\u2069]/gu, '').replace(/[\s·:：\-–—]+$/u, '').trim();
};

/** The Settings header badge. It names the person's support, never what they can use: every tool is free. */
export const SupporterBadge: React.FC = () => {
  useI18n();
  const { state } = useSupport();
  if (!state) return null;
  if (state.supporter === 'lifetime') {
    return <Badge tone="accent"><Crown aria-hidden size={13} />{t("support.lifetime.supporter.9645ff")}</Badge>;
  }
  if (state.supporter === 'subscriber') {
    return <Badge tone="accent"><Heart aria-hidden size={13} />{t("support.proud.supporter.1ba564")}</Badge>;
  }
  return <Badge>{t("support.free.f411a1")}</Badge>;
};

/**
 * The supporter card at the top of Settings: a small black members' card with the tier, one line
 * of thanks and a seal (owner, 21 Dec 2026: option 3 at option 1's size, option 4's seal on the
 * right, a slight animation). Lifetime is gold with a crown, Monthly and Yearly coral with a
 * heart. No buttons: subscriptions are managed in Google Play. Styles: `.chef-supporter`.
 */
export const SupporterCard: React.FC<{ supporter: 'lifetime' | 'subscriber' }> = ({ supporter }) => {
  useI18n();
  const lifetime = supporter === 'lifetime';
  const Icon = lifetime ? Crown : Heart;
  return (
    <div data-tier={supporter} className="chef-supporter flex items-center gap-3 rounded-[12px] px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="chef-supporter-title text-[1.0625rem] leading-tight">
          {lifetime ? t("support.lifetime.supporter.9645ff") : t("support.proud.supporter.1ba564")}
        </p>
        <p className="type-footnote mt-0.5">{t("support.thank.you.for.supporting.pdf.chef.c645eb")}</p>
      </div>
      <span aria-hidden className="chef-supporter-seal grid h-11 w-11 shrink-0 place-items-center rounded-full">
        <Icon size={20} strokeWidth={2} fill="currentColor" />
      </span>
    </div>
  );
};

/** The Monthly, Yearly and Lifetime buttons with Google Play's own prices. Nothing here unlocks anything. */
export const SupportChoices: React.FC<{ onSupported?: () => void }> = ({ onSupported }) => {
  useI18n();
  const { state, busy, support } = useSupport();
  const [result, setResult] = useState<SupportResult | null>(null);
  if (!state) return null;

  const choose = async (plan: SupportPlan) => {
    setResult(null);
    const next = await support(plan);
    if (next === 'supported' && onSupported) onSupported();
    else setResult(next);
  };
  const message = state.pending ? resultMessage('pending') : result ? resultMessage(result) : null;

  // Each plan is a tile: its name over its price, three side by side on a phone (owner, 21 Dec
  // 2026: "doesn't look great"). The name comes from the same translated "Plan · price" line, so no
  // language loses its wording; the tile's accessible name stays that whole line.
  const plans: Array<{ plan: SupportPlan; price: string | null | undefined; key: 'support.monthly.755a07' | 'support.yearly.67e003' | 'support.lifetime.3a44a8' }> = [
    { plan: 'monthly', price: state.monthlyPrice, key: 'support.monthly.755a07' },
    { plan: 'yearly', price: state.yearlyPrice, key: 'support.yearly.67e003' },
    { plan: 'lifetime', price: state.lifetimePrice, key: 'support.lifetime.3a44a8' },
  ];

  return (
    <div className="space-y-2">
      {/* Three in a row, or all three stacked when three no longer fit (largest text): never two and
          one left alone. The flex basis flips from 0 to the full width at that point. */}
      <div className="flex flex-wrap gap-2">
        {plans.filter((item) => item.price).map(({ plan, price, key }) => (
          <button
            key={plan}
            type="button"
            aria-label={t(key, { v0: price })}
            aria-busy={busy === plan || undefined}
            disabled={busy !== null || state.pending}
            onClick={() => void choose(plan)}
            style={{ flex: '1 1 calc((17.5rem - 100%) * 999)' }}
            className="chef-pressable chef-target flex min-h-[4.5rem] flex-col items-center justify-center gap-0.5 rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface-sunken)] px-1.5 py-2 text-center hover:border-[var(--accent-rest)] disabled:cursor-not-allowed disabled:opacity-55"
          >
            <span className="type-footnote chef-wrap-words text-[var(--text-secondary)]">{planName(key)}</span>
            {busy === plan
              ? <Loader2 aria-hidden className="h-5 w-5 animate-spin" />
              : <span className="tabular whitespace-nowrap text-base font-bold text-[var(--text-primary)]">{price}</span>}
          </button>
        ))}
      </div>
      {message && <StatusLine tone={message.tone}>{message.text}</StatusLine>}
      <p className="type-footnote text-[var(--text-tertiary)]">{t("support.renewsShort")}</p>
    </div>
  );
};

/**
 * One gentle ask per app update, on Tools home, after the person has finished enough jobs.
 * "Continue free" is the main button, and closing it changes nothing.
 */
export const SupportPrompt: React.FC = () => {
  useI18n();
  const { state } = useSupport();
  const metadata = useApplicationMetadata();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (shown || pathname !== '/' || metadata.status !== 'ready' || !metadata.value) return;
    // Never stacks on a result sheet or a first-run sheet.
    if (!getWorkspaceSettings().onboardingComplete || document.querySelector('[role="dialog"]')) return;
    const build = metadata.value.build ?? metadata.value.version;
    if (!shouldOfferSupport({ state, finishedJobs: readFinishedJobs(), build, promptedBuild: readPromptedBuild() })) return;
    markSupportPrompted(build);
    setShown(true);
    setOpen(true);
  }, [metadata, pathname, shown, state]);

  return (
    <Sheet
      open={open}
      onClose={() => setOpen(false)}
      title={t("support.enjoying.pdf.chef.577d88")}
      description={t("support.pdf.chef.is.free.for.everyone.and.4332ee")}
      footer={<Button tone="primary" block onClick={() => setOpen(false)}>{t("support.continue.free.feb5a8")}</Button>}
    >
      <SupportChoices onSupported={() => setOpen(false)} />
      <p className="type-footnote mt-2 text-[var(--text-tertiary)]">{t("support.shown.once.per.app.update.0577b2")}</p>
    </Sheet>
  );
};
