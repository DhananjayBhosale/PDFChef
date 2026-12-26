import React from 'react';
import { Capacitor } from '@capacitor/core';

/** Android's optional support is not offered in the iOS app, so the iOS app does not describe it. */
export const isIOSApp = Capacitor.getPlatform() === 'ios';

/** One numbered part of the privacy policy or the terms. */
export const LegalSection: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="space-y-3">
    <h2 className="text-xl font-bold text-slate-900 dark:text-white">{title}</h2>
    <div className="space-y-3 text-slate-700 dark:text-slate-300">{children}</div>
  </section>
);
