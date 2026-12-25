import React, { useLayoutEffect, useRef, useState } from 'react';
import { CornerUpLeft, X } from 'lucide-react';
import { formatNumber, t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { Portal, SegmentedControl } from '../UI/Primitives';
import { currentBookmarkIndex, parsePageNumber, type ReaderBookmark } from '../../services/readerBookmarks';

/** One long scroll, or one page at a time. */
export type ReaderView = 'scroll' | 'pages';

/**
 * The bookmarks. Kept apart and remembered, so typing in the number field does not draw up to
 * 2,000 rows again on every key.
 */
const BookmarkRows = React.memo<{
  bookmarks: ReaderBookmark[];
  current: number;
  currentRef: React.RefObject<HTMLButtonElement | null>;
  listRef: React.RefObject<HTMLUListElement | null>;
  onGo: (page: number) => void;
}>(({ bookmarks, current, currentRef, listRef, onGo }) => (
  <ul ref={listRef} className="tk-rgoto-list chef-scroller" aria-label={t('reader.goTo.bookmarks')}>
    {bookmarks.map((bookmark, index) => (
      <li key={index}>
        <button
          ref={index === Math.max(current, 0) ? currentRef : undefined}
          type="button"
          className="tk-rgoto-row chef-pressable"
          data-level={Math.min(bookmark.level, 3)}
          aria-current={index === current ? 'location' : undefined}
          aria-label={t('reader.goTo.bookmark', { v0: bookmark.title, v1: formatNumber(bookmark.page) })}
          onClick={() => onGo(bookmark.page)}
        >
          {/* The row keeps the app's direction; the title keeps its own inside it. */}
          <span className="tk-rgoto-title"><bdi>{bookmark.title}</bdi></span>
          <span aria-hidden className="tk-rgoto-page tabular">{formatNumber(bookmark.page)}</span>
        </button>
      </li>
    ))}
  </ul>
));

/**
 * The reader's "Go to" card. It opens under the page line ("Page 3 of 36") that was pressed: a page
 * number to type, how the pages are shown, the way back after a jump, and the PDF's own bookmarks when it has them. A file
 * without bookmarks gets one row. It opens at the top on a phone too, so the keyboard never covers
 * the number field. The number row and the way back stay in place; only the bookmarks scroll.
 */
export const ReaderGoTo: React.FC<{
  pageCount: number;
  currentPage: number;
  /** null while they are read. */
  bookmarks: ReaderBookmark[] | null;
  /** The page the last jump left, or null. */
  backPage: number | null;
  /** Pixels from the top of the screen to the card. */
  top: number;
  wide: boolean;
  opener: React.RefObject<HTMLButtonElement | null>;
  view: ReaderView;
  onView: (view: ReaderView) => void;
  onGo: (page: number) => void;
  onClose: () => void;
}> = ({ pageCount, currentPage, bookmarks, backPage, top, wide, opener, view, onView, onGo, onClose }) => {
  useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const currentRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [typed, setTyped] = useState(() => String(currentPage));
  const [invalid, setInvalid] = useState(false);
  const current = bookmarks ? currentBookmarkIndex(bookmarks, currentPage) : -1;
  // On a phone with bookmarks the list is what is wanted first, and a focused field would bring the
  // keyboard up over it. Otherwise the number is ready to type over.
  const listFirst = !wide && Boolean(bookmarks?.length);
  const startRef = useRef(listFirst ? currentRef : fieldRef);
  useDialogFocus(panelRef, onClose, { initial: startRef.current, opener });

  // The list opens at the section being read.
  const placed = useRef(false);
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = currentRef.current;
    if (placed.current || !list || !row || !bookmarks?.length) return;
    placed.current = true;
    list.scrollTop = Math.max(0, row.offsetTop - (list.clientHeight - row.offsetHeight) / 2);
  }, [bookmarks]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const page = parsePageNumber(typed, pageCount);
    if (page === null) {
      setInvalid(true);
      fieldRef.current?.focus();
      fieldRef.current?.select();
      return;
    }
    onGo(page);
  };

  return (
    <Portal>
      <div className="tk-rmenu-scrim tk-rgoto-scrim chef-safe-x" data-wide={wide ? '' : undefined} style={{ paddingTop: top }}>
        <button type="button" tabIndex={-1} aria-label={t('view-pdf.close.7d9eb7')} onClick={onClose} className="absolute inset-0 cursor-default" />
        <div
          ref={panelRef}
          id="viewer-go-to"
          role="dialog"
          aria-modal="true"
          aria-label={t('reader.goTo')}
          aria-busy={bookmarks === null || undefined}
          tabIndex={-1}
          className="tk-rmenu tk-rgoto chef-scroller"
        >
          <form className="tk-rgoto-form" onSubmit={submit} noValidate>
            <label htmlFor="viewer-go-to-page" className="tk-rgoto-label">{t('edit-pdf.page.0a30a8')}</label>
            <input
              ref={fieldRef}
              id="viewer-go-to-page"
              className="chef-field tk-rgoto-field tabular"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              enterKeyHint="go"
              value={typed}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? 'viewer-go-to-range' : 'viewer-go-to-count'}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => { setTyped(event.target.value); setInvalid(false); }}
            />
            <span id="viewer-go-to-count" className="tk-rgoto-count">{t('reader.goTo.of', { v0: formatNumber(pageCount) })}</span>
            <button type="submit" className="tk-btn chef-pressable tk-rgoto-go">{t('reader.goTo.go')}</button>
            <button type="button" onClick={onClose} aria-label={t('view-pdf.close.7d9eb7')} className="chef-pressable chef-target tk-rgoto-close">
              <X aria-hidden size={20} />
            </button>
            {invalid && (
              <p id="viewer-go-to-range" role="alert" className="tk-rgoto-error">{t('reader.goTo.range', { v0: formatNumber(pageCount) })}</p>
            )}
          </form>
          {pageCount > 1 && (
            // A press shows the pages the new way at once; the arrow keys, which pass over a choice, leave the card open.
            <div className="tk-rgoto-view" onClick={(event) => { if (event.detail > 0 && (event.target as Element).closest('[data-value]')) onClose(); }}>
              <SegmentedControl
                fit
                label={t('reader.view')}
                value={view}
                options={[{ value: 'scroll', label: t('reader.view.scroll') }, { value: 'pages', label: t('reader.view.pages') }]}
                onChange={onView}
              />
            </div>
          )}
          {backPage !== null && backPage !== currentPage && (
            <button type="button" className="tk-rgoto-row tk-rgoto-back chef-pressable" onClick={() => onGo(backPage)}>
              <CornerUpLeft aria-hidden size={16} />
              <span>{t('reader.goTo.back', { v0: formatNumber(backPage) })}</span>
            </button>
          )}
          {bookmarks && bookmarks.length > 0 && (
            <BookmarkRows bookmarks={bookmarks} current={current} currentRef={currentRef} listRef={listRef} onGo={onGo} />
          )}
        </div>
      </div>
    </Portal>
  );
};
