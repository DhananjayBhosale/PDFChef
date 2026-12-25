import { t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import React, { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, ChevronRight, Search, X } from 'lucide-react';
import { categoryOrder, tools } from './toolCatalog';
import type { ToolCardData, ToolCategory } from './toolCatalog';
import { matchesToolSearchQuery, toolSearchScore } from '../../services/toolSearch';
import { TabHeader } from '../Layout/AppShell';
import { Badge, BetaBadge, Button, EmptyState, cx } from '../UI/Primitives';
import { useHaptics, useWorkspacePlatform } from '../../hooks/useWorkspaceRuntime';
import { useMonetization } from '../../hooks/useMonetization';
import { ToolIdentity } from './ToolIdentity';
import { markComesHome, markLeavesHome } from './markFlight';
import { loadScreenEarly } from '../../services/screenLoaders';
import { isConfirmEnter } from '../UI/keys';
import { getRecentTools, getWorkspaceSettings } from '../../services/workspace';

type CategoryFilter = 'All' | ToolCategory;

/**
 * Tools home as it was left: the search, the category and how far down the
 * list it was. Kept for this session, so Back from a tool, or the Tools tab,
 * lands in the same place instead of the top of 'All'.
 */
const toolsHome: { query: string; category: CategoryFilter; scrollY: number } = { query: '', category: 'All', scrollY: 0 };

/**
 * The bubble wash behind each mark, recovered from the Android app's
 * `ToolVisuals.kt` palette seeds. Category tinting was tried here and failed on
 * two counts: the four tints said nothing the counted filter above the list did
 * not already say, and they disagreed with the artwork inside them — a green
 * bubble under a red-and-grey compressor. Worse, in dark theme the Edit tint
 * resolved to `--ink-900`, so fourteen of the thirty-four rows carried a
 * saturated maroon block and the catalog read as a list of errors.
 *
 * These seeds are the colours the marks were drawn from, so the wash agrees
 * with its icon instead of competing with it. Stored as `R G B` and composited
 * at 13% over whatever surface is behind them, which is Android's own dark
 * formula and within a point of its light one — and, unlike `color-mix`, it
 * adapts to both themes on the WebKit versions this app still supports.
 */
const TOOL_TINT: Record<string, string> = {
  MAKE_PDF: '228 33 33',
  COMPRESS: '111 124 144',
  MERGE: '228 33 33',
  SPLIT: '215 106 69',
  EDIT_PDF: '231 90 107',
  MAKE_FILLABLE: '46 141 138',
  SIGN_PDF: '231 90 107',
  WATERMARK: '228 33 33',
  PROTECT: '111 124 144',
  UNLOCK: '209 138 31',
  DELETE_PAGES: '228 33 33',
  PAGE_NUMBERS: '111 124 144',
  REORDER_PAGES: '111 124 144',
  ROTATE_PAGES: '209 138 31',
  FLATTEN_PDF: '111 124 144',
  EXTRACT_PAGES: '209 138 31',
  JPG_TO_PDF: '46 141 138',
  PDF_TO_JPG: '83 170 144',
  PDF_TO_DOC: '46 141 138',
  DOC_TO_PDF: '46 141 138',
  PPTX_TO_PDF: '215 106 69',
  OCR_TEXT: '46 141 138',
  METADATA: '111 124 144',
  REPAIR_PDF: '215 106 69',
  COMPARE_PDF: '115 148 59',
};

/**
 * Reader and the web-only tools have no generated mark to take a colour from,
 * so they take the product's own logo red rather than an invented hue. Android
 * seeds five of its tools from exactly this colour, so the rows sit in the same
 * family instead of reading as a lesser tier of the catalog.
 */
const BRAND_TINT = '228 33 33';

const tintFor = (tool: ToolCardData) =>
  (tool.androidTool && TOOL_TINT[tool.androidTool]) || BRAND_TINT;

const homeTools: ToolCardData[] = [
  ...tools.filter((tool) => tool.path === '/make-pdf'),
  ...tools.filter((tool) => tool.path === '/view'),
  ...tools.filter((tool) => tool.path !== '/make-pdf' && tool.path !== '/view'),
];

/**
 * Android's proportional segment weights, so the strip keeps the same shape:
 * the longest label gets the most room instead of every option getting a sixth
 * of the width. They are grow factors over natural width, so a label is never
 * squeezed — if the six no longer fit on one line the strip scrolls.
 */
const CATEGORY_WEIGHT: Record<CategoryFilter, number> = {
  All: 4,
  Create: 6,
  Edit: 4,
  Optimize: 8,
  Convert: 7,
  Secure: 6,
};

/**
 * Android's home row, to the dp: 72px minimum, 14x10 padding, a 48px bubble
 * carrying 32px of generated artwork, 14px to the text, a 14/20 SemiBold name
 * and a 22px chevron. The bubble, its radius and the paddings stay in px so the
 * icon column, and therefore the divider, holds its position while the type
 * scales; the row's own height is a minimum, so it grows.
 */
/** The Android home catalogue wording, kept byte-for-byte for shared identity. */
const ANDROID_HOME_SUBTITLES: Record<string, string> = {
  get MAKE_PDF() { return t("dashboard.scan.paper.with.the.camera.3eef24"); },
  get COMPRESS() { return t("dashboard.same.pages.smaller.file.06c228"); },
  get MERGE() { return t("dashboard.several.files.in.one.out.e4229a"); },
  get SPLIT() { return t("dashboard.chops.one.file.into.several.2ad879"); },
  get EDIT_PDF() { return t("dashboard.retype.text.add.shapes.and.images.39d7b7"); },
  get MAKE_FILLABLE() { return t("dashboard.detects.and.adds.fillable.fields.0bb856"); },
  get SIGN_PDF() { return t("dashboard.handwritten.not.a.certificate.d06a2e"); },
  get WATERMARK() { return t("dashboard.stamps.your.mark.on.every.page.73057d"); },
  get PROTECT() { return t("dashboard.adds.a.password.to.open.it.f7c2c9"); },
  get UNLOCK() { return t("dashboard.needs.the.current.password.97bbe6"); },
  get DELETE_PAGES() { return t("dashboard.drops.the.pages.you.pick.2e1c86"); },
  get PAGE_NUMBERS() { return t("dashboard.numbers.every.page.for.you.87e1ba"); },
  get REORDER_PAGES() { return t("dashboard.drag.pages.into.a.better.order.154b84"); },
  get ROTATE_PAGES() { return t("dashboard.for.pages.that.came.out.sideways.b91873"); },
  get FLATTEN_PDF() { return t("dashboard.bakes.form.fields.into.the.page.9b32b7"); },
  get EXTRACT_PAGES() { return t("dashboard.keeps.only.the.pages.you.pick.e0d67e"); },
  get JPG_TO_PDF() { return t("dashboard.photos.in.one.tidy.pdf.out.a7716d"); },
  get PDF_TO_JPG() { return t("dashboard.every.page.becomes.a.picture.c57b65"); },
  get PDF_TO_DOC() { return t("dashboard.a.word.file.needs.real.text.not.4eda1d"); },
  get DOC_TO_PDF() { return t("dashboard.text.only.and.docx.files.only.3f3c4e"); },
  get PPTX_TO_PDF() { return t("dashboard.pptx.slides.only.review.font.substitutions.87078d"); },
  get OCR_TEXT() { return t("dashboard.lifts.the.words.out.as.plain.text.cf5602"); },
  get METADATA() { return t("dashboard.title.author.and.other.quiet.details.6115d1"); },
  get REPAIR_PDF() { return t("dashboard.fixes.minor.issues.only.79af0d"); },
  get COMPARE_PDF() { return t("dashboard.a.quick.overview.not.a.page.by.13efce"); },
};

const subtitleFor = (tool: ToolCardData) =>
  tool.androidTool ? ANDROID_HOME_SUBTITLES[tool.androidTool] ?? tool.description : tool.description;

const ToolRow: React.FC<{
  tool: ToolCardData;
  eager?: boolean;
  availableOnDevice?: boolean;
}> = ({ tool, eager = false, availableOnDevice = true }) => {
  useI18n();
  const haptic = useHaptics();
  const displayName = tool.path === '/view' ? t("dashboard.read.pdf.b00d88") : tool.name;
  const subtitle = subtitleFor(tool);

  return (
    <Link
      to={tool.path}
      state={tool.path === '/view' ? { readAnother: true } : undefined}
      onPointerDown={() => { haptic('selection'); loadScreenEarly(tool.path); }}
      onClick={(event) => markLeavesHome(event, tool.path)}
      className="chef-pressable chef-pressable-row flex min-h-[72px] items-center gap-[14px] px-[14px] py-[10px] outline-none focus-visible:bg-[var(--surface-sunken)] md:min-h-[56px] md:gap-3 md:px-3 md:py-2"
    >
      <span
        aria-hidden
        data-tool-mark={tool.path}
        style={{ backgroundColor: `rgb(${tintFor(tool)} / 0.13)` }}
        className="grid h-[48px] w-[48px] shrink-0 place-items-center rounded-[12px] md:h-[40px] md:w-[40px]"
      >
        <ToolIdentity
          tool={tool}
          eager={eager}
          size={22}
          assetSize={32}
          className="text-[var(--accent-on-quiet)]"
          assetClassName="h-[32px] w-[32px] object-contain md:h-[28px] md:w-[28px]"
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <span className="chef-wrap-words text-[0.875rem] font-semibold leading-[1.4286] text-[var(--text-primary)] md:text-[0.9375rem]">
            {displayName}
          </span>
          {tool.beta && (
            <BetaBadge>{t("dashboard.beta.703390")}</BetaBadge>
          )}
          {tool.availability === 'native-only' && !availableOnDevice && (
            <Badge tone="neutral" className="!px-1.5 !text-[0.75rem] !tracking-[0.06em]">{t("dashboard.not.available.67a926")}</Badge>
          )}
        </span>
        {/* One quiet line under the name, as on the Android home screen. Regular
            weight rather than medium: thirty-four of these stacked at 12px were
            competing with the titles they sit under. */}
        {subtitle && (
          <span className="chef-clamp-2 mt-0.5 block text-[0.75rem] font-normal leading-[1.3333] text-[var(--text-secondary)]">
            {subtitle}
          </span>
        )}
      </span>
      {/* Android draws this at 0.72 alpha. Thirty-four of them make a column of
          their own, and at full strength that column competes with the titles. */}
      <ChevronRight aria-hidden size={22} className="rtl:rotate-180 shrink-0 text-[var(--text-tertiary)] opacity-70" />
    </Link>
  );
};

/** How many recently used tools Home offers above the list. */
const RECENT_TOOL_COUNT = 4;

/**
 * The tools last opened on this device, newest first (path to 9, part 2): read once when Home
 * opens, from the local list the app keeps. None while "Keep results in Recent" is off.
 */
const readRecentTools = (): ToolCardData[] => {
  try {
    if (!getWorkspaceSettings().keepLocalHistory) return [];
    return getRecentTools()
      .map((record) => tools.find((tool) => tool.path === record.path))
      .filter((tool): tool is ToolCardData => Boolean(tool))
      .slice(0, RECENT_TOOL_COUNT);
  } catch {
    return [];
  }
};

/** One recently used tool: its mark and name, one tap to open it. */
const RecentToolLink: React.FC<{ tool: ToolCardData }> = ({ tool }) => {
  useI18n();
  const haptic = useHaptics();
  return (
    <Link
      to={tool.path}
      state={tool.path === '/view' ? { readAnother: true } : undefined}
      onPointerDown={() => { haptic('selection'); loadScreenEarly(tool.path); }}
      onClick={(event) => markLeavesHome(event, tool.path)}
      className="chef-pressable inline-flex min-h-touch max-w-full items-center gap-2 rounded-[var(--radius-pill)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] py-1 pe-3.5 ps-1.5 text-[0.875rem] font-semibold leading-[1.3] text-[var(--text-primary)] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
    >
      <span
        aria-hidden
        data-tool-mark={tool.path}
        style={{ backgroundColor: `rgb(${tintFor(tool)} / 0.13)` }}
        className="grid h-8 w-8 shrink-0 place-items-center rounded-full"
      >
        <ToolIdentity tool={tool} size={16} assetSize={22} className="text-[var(--accent-on-quiet)]" assetClassName="h-[22px] w-[22px] object-contain" />
      </span>
      <span className="chef-wrap-words min-w-0">{tool.path === '/view' ? t("dashboard.read.pdf.b00d88") : tool.name}</span>
    </Link>
  );
};

/** The rows for a query and a category: today's list order at rest, best match first while searching. */
const rankTools = (trimmed: string, category: CategoryFilter) => {
  const searching = trimmed.length > 0;
  const matches = (searching ? tools : homeTools).filter(
    (tool) => (category === 'All' || tool.category === category) && matchesToolSearchQuery(tool, trimmed),
  );
  if (!searching) return matches;
  return matches.sort((left, right) => {
    const scoreDelta = toolSearchScore(right, trimmed) - toolSearchScore(left, trimmed);
    if (scoreDelta !== 0) return scoreDelta;
    return tools.indexOf(left) - tools.indexOf(right);
  });
};

export const Dashboard: React.FC = () => {
  const { revision } = useI18n();
  const platform = useWorkspacePlatform();
  const { available: monetizationAvailable, loading: monetizationLoading, access, freeRemaining } = useMonetization();
  const [query, setQuery] = useState(toolsHome.query);
  const [category, setCategory] = useState<CategoryFilter>(toolsHome.category);
  const deferredQuery = useDeferredValue(query);
  const searchRef = useRef<HTMLInputElement>(null);
  const [recentTools] = useState(readRecentTools);

  useEffect(() => {
    toolsHome.query = query;
    toolsHome.category = category;
  }, [query, category]);

  // Before paint, so the list never shows a frame at the top before it jumps back.
  useLayoutEffect(() => {
    window.scrollTo({ top: toolsHome.scrollY, behavior: 'auto' });
    markComesHome(document.getElementById('main'));
    const remember = () => {
      toolsHome.scrollY = window.scrollY;
    };
    window.addEventListener('scroll', remember, { passive: true });
    return () => window.removeEventListener('scroll', remember);
  }, []);

  // The six category chips: one row when they fit. When they do not (German, a narrow phone),
  // equal columns, so six chips make full rows and none drops onto a row alone (fix round
  // 2 Dec 2026, item 11). Measured from each label's own width and the space the bar may take,
  // so the choice never depends on the layout it picks.
  const categoryBarRef = useRef<HTMLDivElement>(null);
  const [categoryColumns, setCategoryColumns] = useState(0);
  useLayoutEffect(() => {
    const bar = categoryBarRef.current;
    const holder = bar?.parentElement;
    if (!bar || !holder) return undefined;
    const px = (value: string) => parseFloat(value) || 0;
    const measure = () => {
      const barStyle = getComputedStyle(bar);
      const holderStyle = getComputedStyle(holder);
      const space = holder.clientWidth - px(holderStyle.paddingLeft) - px(holderStyle.paddingRight)
        - px(barStyle.paddingLeft) - px(barStyle.paddingRight) - px(barStyle.borderLeftWidth) - px(barStyle.borderRightWidth);
      const gap = px(barStyle.columnGap);
      const widths = (Array.from(bar.children) as HTMLElement[]).map((chip) => {
        const chipStyle = getComputedStyle(chip);
        const label = chip.firstElementChild as HTMLElement | null;
        return Math.max(px(chipStyle.minWidth), (label?.getBoundingClientRect().width ?? 0) + px(chipStyle.paddingLeft) + px(chipStyle.paddingRight));
      });
      const row = widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1);
      const widest = Math.max(0, ...widths);
      setCategoryColumns(row <= space + 0.5 ? 0 : widest * 3 + gap * 2 <= space + 0.5 ? 3 : 2);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(holder);
    (Array.from(bar.children) as HTMLElement[]).forEach((chip) => { if (chip.firstElementChild) observer.observe(chip.firstElementChild); });
    return () => observer.disconnect();
  }, [revision]);

  const categoryCounts = useMemo(() => {
    const counts: Record<CategoryFilter, number> = { All: tools.length, Create: 0, Edit: 0, Convert: 0, Secure: 0, Optimize: 0 };
    for (const tool of tools) counts[tool.category] += 1;
    return counts;
  }, []);

  const trimmed = deferredQuery.trim();
  const searching = trimmed.length > 0;

  const filteredTools = useMemo(() => rankTools(trimmed, category), [category, trimmed, revision]);

  // Enter in the search opens the first match, the row a keyboard user would otherwise Tab eight
  // times to reach (research r1, desktop-06). The live query, not the deferred one.
  const navigate = useNavigate();
  const openFirstMatch = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isConfirmEnter(event) || !query.trim()) return;
    const first = rankTools(query.trim(), category)[0];
    if (!first) return;
    event.preventDefault();
    navigate(first.path, { state: first.path === '/view' ? { readAnother: true } : undefined });
  };

  const reset = useCallback(() => {
    setQuery('');
    setCategory('All');
    searchRef.current?.focus();
  }, []);

  // Now that this line is read as well as announced, it has to parse as a
  // sentence and it has to say which query it is reporting on.
  const resultSummary = searching
    ? t("dashboard..357c24", { v2: trimmed, count: filteredTools.length })
    : '';

  return (
    <>
      <TabHeader
        title="PDF Chef"
        leading={
          // Android's 50dp mark at the reader's default text size, and smaller
          // as that text grows: the mark is fixed artwork beside a name that
          // scales, so at 200% it was taking a third of a 320px line away from
          // the product's own name. Dividing by the scale keeps the two in
          // proportion, and the floor stops it from disappearing.
          <img
            src="/pdf-chef-logo-exact.webp"
            alt=""
            aria-hidden
            width={50}
            height={50}
            style={{
              width: 'clamp(40px, calc(50px / (var(--text-scale, 1) * var(--system-text-scale, 1))), 50px)',
              height: 'clamp(40px, calc(50px / (var(--text-scale, 1) * var(--system-text-scale, 1))), 50px)',
            }}
            className="shrink-0 object-contain md:hidden"
          />
        }
      />

      {/* The page padding sits outside the measure, exactly as `TabHeader` sets
          it up, so the title, the assurance line, the field and the list all
          share one left edge. Nested inside the measure it lost 32px at desktop
          widths and everything below the title sat inset from it. */}
      <div className="px-4 md:px-8">
        <div className="mx-auto max-w-4xl">
          {/* A statement that is always true does not need a container. This was
              a bordered, shadowed 46px card sitting directly above a bordered
              38px field and a bordered 46px strip: three lozenges of nearly the
              same height, radius and weight, and no hierarchy between them.
              As a line it belongs to the title above it, the field below it
              becomes the one control in the header, and at 200% text it wraps
              from the glyph instead of centring four lines against it. */}
          {/* Three short, ticked promises rather than a sentence: they read at a
              glance and stay one line in every app language at phone width. The
              ticks are sized in rem, unlike the tool bubbles, so they keep in
              proportion to the words at 200% text and wrap with them. */}
          <ul role="list" className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {(["dashboard.private.c63eb6", "dashboard.safe.4f9f0d", "dashboard.no.uploads.6d155c"] as const).map(key => (
              <li key={key} className="flex items-center gap-1.5 text-[0.8125rem] font-semibold leading-[1.4] text-[var(--status-success-text)]">
                <span
                  aria-hidden
                  className="grid h-[1.125rem] w-[1.125rem] shrink-0 place-items-center rounded-full bg-[var(--status-success-quiet)]"
                >
                  <Check size={12} strokeWidth={3} className="h-[0.75rem] w-[0.75rem]" />
                </span>
                {t(key)}
              </li>
            ))}
          </ul>
          {monetizationAvailable && (
            <p className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-0 text-xs leading-5 text-[var(--text-secondary)]">
              {/* The App Store can take seconds to answer at launch. Until it does, the count is
                  unknown, not zero; the link beside it keeps the row's height meanwhile. */}
              <span>
                {access?.unlocked
                  ? t("dashboard.pro.access.is.active.194781")
                  : access || !monetizationLoading
                    ? t("dashboard.full.job.left.in.this.7.day.252761", { v0: freeRemaining ?? 0, count: freeRemaining })
                    : null}
              </span>
              <Link
                to="/settings"
                className="chef-pressable relative font-semibold text-[var(--accent-text)] underline underline-offset-2 before:absolute before:-inset-x-2 before:-inset-y-3.5 before:content-['']"
              >
                {access?.unlocked ? t("dashboard.manage.pro.9af89a") : t("dashboard.unlock.pro.3d173f")}
              </Link>
            </p>
          )}
        </div>
      </div>

      {/* Search sits above the filter, because a typed query outranks a tapped
          one. It rides with the page on phones, the way the Android list does;
          on a tall desktop window it sticks, because there the list runs far
          enough past the fold for the field to be worth keeping. The sticky
          element is the full-width one, so the backing colour reaches the
          window edges rather than stopping at the measure. */}
      <div className="mt-3 px-4 md:sticky md:top-0 md:z-20 md:bg-[var(--surface-canvas)] md:px-8 md:pb-3 md:pt-2">
        <div className="mx-auto max-w-4xl">
          {/* 38px of visual inside a 48px target: the label takes the extra
              five pixels a side back out of the layout, so the rhythm stays
              Android's and the pressable region still clears the touch floor.

              The prompt is one word, not the Android field's five. A single
              unwrappable line of "Smart search tools..." read as "Smart search
              to" at 200% text, which is a prompt that has stopped prompting.
              A 320px screen at 200% leaves about 190px for the prompt and the
              interface font is the reader's choice, so two words are not safe
              across Manrope, a serif or a monospace. One word renders in full
              in every combination; the accessible name still states the full
              scope, and the glyph beside it is what makes the field a search
              field whether or not anything is typed. */}
          <label
            htmlFor="tool-search"
            className="relative -my-[5px] flex min-h-touch w-full items-center"
          >
            <Search
              aria-hidden
              size={20}
              className="pointer-events-none absolute start-[16px] top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]"
            />
            <input
              ref={searchRef}
              id="tool-search"
              type="search"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={openFirstMatch}
              placeholder={t("dashboard.search.49c266")}
              aria-label={t("dashboard.search.2fba3d", { count: tools.length })}
              aria-describedby="tool-search-status"
              className={cx(
                // Android's field is 16sp Medium, and so is its prompt. Bold
                // was making an empty field read as a heading rather than as
                // something to type into.
                'w-full rounded-[22px] border border-[var(--border-strong)] bg-[var(--surface-raised)] py-[0.4375rem] ps-[46px] text-[1rem] font-medium leading-[1.375] text-[var(--text-primary)] outline-none transition-colors duration-transition ease-settle placeholder:font-medium placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent-rest)]',
                // The trailing 44px is reserved only while the clear control is
                // actually there, so the empty field gives that width back to
                // the prompt at large text sizes.
                query ? 'pe-[46px]' : 'pe-[16px]',
              )}
            />
            {query && (
              <button
                type="button"
                onClick={reset}
                aria-label={t("dashboard.clear.search.3b7ea5")}
                className="chef-pressable chef-target absolute end-0 top-1/2 grid -translate-y-1/2 place-items-center rounded-[var(--radius-pill)] text-[var(--text-secondary)]"
              >
                <X aria-hidden size={20} />
              </button>
            )}
          </label>

          {/* The live region stays mounted so announcements keep working, and
              it shows itself once it has something to report. A prompt vanishes
              the moment someone types; this is the line that stays, states what
              the field just did, and wraps instead of clipping at any text
              size. */}
          <p
            id="tool-search-status"
            role="status"
            aria-live="polite"
            // With no match the empty state below says it; the count stays for screen readers only (ui14 PDF-F-002).
            className={cx(
              searching && filteredTools.length > 0
                ? 'chef-wrap-words mt-2 px-1 text-[0.75rem] font-medium leading-[1.3333] text-[var(--text-secondary)]'
                : 'sr-only',
            )}
          >
            {resultSummary}
          </p>

          {/* 46px shell, 3px inset, 38px segments. Where the six don't fit one row (German,
              a narrow phone, large text) the strip becomes equal columns, two full rows of three,
              instead of scrolling a category out of reach (T-11, DESIGN.md); the row gap is wider than the 48px
              hit extension so two rows never share a target. The segments grow to fill each row.
              On desktop the segments keep their own width with the same padding, so the
              labels sit evenly apart (T-16).

              Selection is a raised chip on a sunken track — the shape a native
              segmented control uses — rather than a flat red field. The accent
              stays, on the label, because selection is one of the things the
              accent is for. */}
          <div
            ref={categoryBarRef}
            role="group"
            aria-label={t("dashboard.filter.tools.by.category.72789b")}
            data-wrapped={categoryColumns ? categoryColumns : undefined}
            style={categoryColumns ? { gridTemplateColumns: `repeat(${categoryColumns}, minmax(0, 1fr))` } : undefined}
            className={cx(
              'mt-3 w-full items-stretch gap-x-[2px] gap-y-[12px] rounded-[20px] border border-[var(--border-hairline)] bg-[var(--surface-sunken)] p-[3px] md:w-fit md:max-w-full',
              categoryColumns ? 'grid' : 'flex flex-wrap',
            )}
          >
            {categoryOrder.map((item) => {
              const selected = item === category;
              const count = categoryCounts[item];
              return (
                <button
                  key={item}
                  type="button"
                  aria-pressed={selected}
                  aria-label={t("dashboard..baa7b4", { v0: t(`category.${item}`), count: count })}
                  onClick={() => setCategory(item)}
                  style={{ flexGrow: CATEGORY_WEIGHT[item] }}
                  className={cx(
                    'chef-pressable chef-hit-y flex min-h-[38px] min-w-touch grow shrink-0 basis-auto items-center justify-center whitespace-nowrap rounded-[var(--radius-row)] px-[2px] py-1 md:grow-0 md:px-3',
                    'text-[0.75rem] leading-[1.3333] transition-colors duration-transition ease-settle min-[360px]:text-[0.8125rem] min-[420px]:text-[0.875rem]',
                    selected
                      ? 'bg-[var(--surface-raised)] font-semibold text-[var(--accent-on-quiet)] shadow-[var(--elevation-raised)] ring-1 ring-inset ring-[var(--border-strong)]'
                      : 'font-medium text-[var(--text-secondary)]',
                  )}
                >
                  <span aria-hidden>{t(`category.${item}`)}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="px-4 md:px-8">
        <div className="mx-auto max-w-4xl">
          {/* Recently used: one tap back to a tool used before, at rest only (not while
              searching or filtering), and absent until a tool has been used. */}
          {!searching && category === 'All' && recentTools.length > 0 && (
            <section aria-labelledby="home-recent-tools" className="mt-3.5">
              <h2 id="home-recent-tools" className="text-[0.8125rem] font-semibold leading-[1.4] text-[var(--text-secondary)]">{t('home.recentTools')}</h2>
              <ul role="list" className="mt-2 flex flex-wrap gap-2">
                {recentTools.map((tool) => (
                  <li key={tool.id} className="max-w-full"><RecentToolLink tool={tool} /></li>
                ))}
              </ul>
            </section>
          )}
          {filteredTools.length === 0 ? (
            <EmptyState
              icon={<Search size={30} />}
              title={t("dashboard.no.tool.matches.that.918414")}
              body={t("dashboard.try.a.plainer.word.for.what.you.4c542c")}
              action={
                <Button tone="secondary" onClick={reset}>{category === 'All' ? t("dashboard.clear.search.3b7ea5") : t("dashboard.clear.search.and.filter.747a23")}</Button>
              }
            />
          ) : (
            <ul className="chef-divided-list mt-3.5 overflow-hidden rounded-[var(--radius-row)] border border-[var(--border-hairline)] bg-[var(--surface-raised)]">
              {filteredTools.map((tool, index) => (
                <li key={tool.id}>
                  {/* Only the rows that can be on screen at first paint fetch
                      eagerly; the rest of the catalog decodes as it is reached. */}
                  <ToolRow
                    tool={tool}
                    eager={index < 5}
                    availableOnDevice={
                      tool.path !== '/verify-signatures'
                      || platform.pdfReader?.supportsSignatureVerification === true
                    }
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </>
  );
};
