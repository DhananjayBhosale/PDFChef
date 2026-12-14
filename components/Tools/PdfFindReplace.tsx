import { t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import React, { useEffect, useRef } from 'react';
import { ArrowDown, ArrowUp, CaseSensitive, Replace, X } from 'lucide-react';
import { isConfirmEnter } from '../UI/keys';

/**
 * Find and replace across the document's paragraphs.
 *
 * The bar deliberately stays one row on a phone and reveals the replace row only when asked, so
 * the page it is searching does not disappear behind its own controls. Navigation puts the
 * platform's own selection on the match rather than drawing a highlight, which means the match is
 * already selected and ready to type over.
 */

interface Props {
  query: string;
  replacement: string;
  caseSensitive: boolean;
  matchCount: number;
  activeMatch: number;
  scanning: boolean;
  showReplace: boolean;
  compact: boolean;
  /** What Replace all just did. */
  report?: string;
  onQueryChange: (value: string) => void;
  onReplacementChange: (value: string) => void;
  onCaseSensitiveChange: (value: boolean) => void;
  onShowReplaceChange: (value: boolean) => void;
  onStep: (delta: number) => void;
  onReplaceOne: () => void;
  onReplaceAll: () => void;
  onClose: () => void;
}

export const PdfFindReplace: React.FC<Props> = ({
  query,
  replacement,
  caseSensitive,
  matchCount,
  activeMatch,
  scanning,
  showReplace,
  compact,
  report = '',
  onQueryChange,
  onReplacementChange,
  onCaseSensitiveChange,
  onShowReplaceChange,
  onStep,
  onReplaceOne,
  onReplaceAll,
  onClose,
}) => {
  useI18n();
  const queryRef = useRef<HTMLInputElement>(null);
  // Stepping and toggling leave the caret in whichever field has it, so the keyboard stays up.
  const keepFocus = (event: React.PointerEvent) => event.preventDefault();

  const replacementRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    queryRef.current?.focus();
  }, []);

  // Opening Replace means the next thing typed is the replacement.
  useEffect(() => {
    if (showReplace) replacementRef.current?.focus();
  }, [showReplace]);

  const fieldClass = 'h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-rest)]';
  const iconClass = 'chef-pressable chef-target grid shrink-0 place-items-center rounded-[var(--radius-control)] text-[var(--text-secondary)] disabled:opacity-55';
  const stepButtons = (
    <>
      <button type="button" aria-label={t("pdf-find-replace.previous.match.daa2f8")} disabled={matchCount === 0} onPointerDown={keepFocus} onClick={() => onStep(-1)} className={iconClass}><ArrowUp aria-hidden size={19} /></button>
      <button type="button" aria-label={t("pdf-find-replace.next.match.825e5a")} disabled={matchCount === 0} onPointerDown={keepFocus} onClick={() => onStep(1)} className={iconClass}><ArrowDown aria-hidden size={19} /></button>
    </>
  );

  return (
    <section
      data-testid="pdf-find-replace"
      aria-label={t("pdf-find-replace.find.and.replace.9898ad")}
      // On a phone it sits flat on the bar, like the paragraph dock, rather than as a card over it.
      className={compact
        ? 'mx-auto mb-2 max-w-md border-b border-[var(--border-hairline)] pb-2'
        : 'mb-2 rounded-[var(--radius-field)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-2 shadow-lg'}
    >
      {/* On a phone the query field and the controls each get their own row: six touch targets and
          a text field do not fit across 390px without squeezing the field down to nothing. */}
      <div className={compact ? 'flex flex-col gap-1.5' : 'flex items-center gap-1.5'}>
        <div className="flex items-center gap-1.5">
        <input
          ref={queryRef}
          type="search"
          value={query}
          aria-label={t("pdf-find-replace.find.in.this.pdf.18ee4b")}
          placeholder={t("pdf-find-replace.find.in.this.pdf.18ee4b")}
          enterKeyHint="search"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(event) => onQueryChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (isConfirmEnter(event)) {
              event.preventDefault();
              onStep(event.shiftKey ? -1 : 1);
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              onClose();
            }
          }}
          className={fieldClass}
        />
        {/* Phone: previous and next sit beside the field, where the typing is (ui14 PDF-F-129). */}
        {compact && stepButtons}
        {compact && (
          <button type="button" aria-label={t("pdf-find-replace.close.find.eb903c")} onClick={onClose} className={iconClass}><X aria-hidden size={19} /></button>
        )}
        </div>
        <div className="flex items-center gap-1.5">
        <span
          aria-live="polite"
          data-testid="pdf-find-count"
          className="tabular shrink-0 px-1 text-xs font-semibold text-[var(--text-secondary)]"
        >
          {scanning ? t("pdf-find-replace.searching.c31723") : report ? '' : query ? (matchCount > 0 ? t("pdf-find-replace.of.ef59ff", { v0: activeMatch + 1, v1: matchCount }) : t("pdf-find-replace.none.dc937b")) : ''}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          aria-label={t("pdf-find-replace.match.case.619880")}
          aria-pressed={caseSensitive}
          onPointerDown={keepFocus}
          onClick={() => onCaseSensitiveChange(!caseSensitive)}
          className={`${iconClass} ${caseSensitive ? 'bg-[var(--accent-quiet)] text-[var(--accent-on-quiet)]' : ''}`}
        ><CaseSensitive aria-hidden size={19} /></button>
        {!compact && stepButtons}
        <button
          type="button"
          aria-label={t("pdf-find-replace.replace.95e154")}
          aria-pressed={showReplace}
          aria-expanded={showReplace}
          onPointerDown={keepFocus}
          onClick={() => onShowReplaceChange(!showReplace)}
          // The toggle carries its word on a phone, where the row has room for it (ui14 PDF-F-129).
          className={`${iconClass} ${compact ? '!flex items-center gap-1.5 px-2.5 text-sm font-semibold' : ''} ${showReplace ? 'bg-[var(--accent-quiet)] text-[var(--accent-on-quiet)]' : ''}`}
        ><Replace aria-hidden size={19} />{compact && <span aria-hidden>{t("pdf-find-replace.replace.95e154")}</span>}</button>
        {!compact && (
          <button type="button" aria-label={t("pdf-find-replace.close.find.eb903c")} onClick={onClose} className={iconClass}><X aria-hidden size={19} /></button>
        )}
        </div>
      </div>

      {showReplace && (
        <div className="mt-1.5 flex items-center gap-1.5">
          <input
            ref={replacementRef}
            type="text"
            value={replacement}
            aria-label={t("pdf-find-replace.replace.with.8382d3")}
            placeholder={t("pdf-find-replace.replace.with.8382d3")}
            // Found on a phone: Gboard capitalised the replacement, which then landed mid-sentence.
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(event) => onReplacementChange(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (isConfirmEnter(event)) {
                event.preventDefault();
                onReplaceOne();
              }
            }}
            className={fieldClass}
          />
          <button
            type="button"
            disabled={matchCount === 0}
            onPointerDown={keepFocus}
            onClick={onReplaceOne}
            className="chef-pressable chef-hit-y h-11 shrink-0 rounded-[var(--radius-control)] border border-[var(--border-strong)] px-3 text-xs font-bold text-[var(--text-primary)] disabled:opacity-55"
          >{t("pdf-find-replace.replace.95e154")}</button>
          <button
            type="button"
            disabled={matchCount === 0}
            onPointerDown={keepFocus}
            onClick={onReplaceAll}
            className="chef-pressable chef-hit-y h-11 shrink-0 rounded-[var(--radius-control)] border border-[var(--border-strong)] px-3 text-xs font-bold text-[var(--text-primary)] disabled:opacity-55"
          >{t('pdf-find-replace.replace.all')}</button>
        </div>
      )}
      {report && (
        <p role="status" data-testid="pdf-find-report" className="px-1 pt-1.5 text-xs font-semibold leading-4 text-[var(--status-success-text)]">{report}</p>
      )}
    </section>
  );
};
