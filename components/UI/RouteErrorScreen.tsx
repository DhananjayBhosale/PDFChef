import React, { useEffect, useState } from 'react';
import { useRouteError } from 'react-router-dom';
import { t } from '../../services/i18n/core.ts';
import { looksLikeStaleChunk, reloadOnceForStaleChunk } from '../../services/staleChunkReload';
import { Button } from './Primitives';

/**
 * The router's error screen: a screen that failed to draw, or whose code could not be loaded,
 * shows this card instead of React Router's developer page with a stack trace (review C-6).
 */
export const RouteErrorScreen: React.FC = () => {
  const error = useRouteError();
  // A file the new release removed: reload once and most people never see this card.
  const [reloading] = useState(() => looksLikeStaleChunk(error) && reloadOnceForStaleChunk());

  useEffect(() => {
    if (!reloading) console.error(error);
  }, [error, reloading]);

  if (reloading) return null;

  return (
    <main className="chef-safe-x flex min-h-[100dvh] items-center justify-center bg-[var(--surface-canvas)] p-4">
      <section
        role="alert"
        aria-labelledby="route-error-title"
        className="w-full max-w-md space-y-4 rounded-[var(--radius-sheet)] border border-[var(--border-strong)] bg-[var(--surface-raised)] p-5 shadow-[var(--elevation-sheet)]"
      >
        <h1 id="route-error-title" className="type-title3 font-semibold text-[var(--text-primary)]">{t('app.error.title')}</h1>
        <p className="text-sm text-[var(--text-secondary)]">{t('app.error.body')}</p>
        <div className="space-y-2">
          <Button tone="primary" block onClick={() => window.location.reload()}>{t('app.error.reload')}</Button>
          <Button tone="secondary" block onClick={() => window.location.assign('/')}>{t('app.error.goToTools')}</Button>
        </div>
      </section>
    </main>
  );
};
