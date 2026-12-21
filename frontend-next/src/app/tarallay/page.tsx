'use client';
import React, { useMemo } from 'react';
import Link from 'next/link';
import { useLanguage } from '@/contexts/LanguageContext';
import TarallayHistory from '@/components/homepage/TarallayHistory';
import { bodyFont, displayFont } from '@/components/homepage/home-fonts';
import { makeDateFormatter } from '@/components/homepage/home-utils';
import '@/components/homepage/home.css';

/** The theater team's own page. For now it introduces the team and lists its plays; more is added later. */
export default function TarallayTeamPage() {
  const { t, language } = useLanguage();
  const formatDate = useMemo(() => makeDateFormatter(language), [language]);

  return (
    <div className={`hp ${displayFont.variable} ${bodyFont.variable}`}>
      <section className="hp-hero hp-team-hero" aria-labelledby="hp-team-title">
        <div className="hp-hero-inner hp-hero-inner--solo">
          <div className="hp-hero-copy">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/tarallay-logo.png" alt={t('hp.logo.alt')} width={351} height={498} className="hp-logo" />
            <h1 id="hp-team-title" className="hp-title">{t('tarallay.page.title')}</h1>
            <p className="hp-lede">{t('tarallay.page.lede')}</p>
            <div className="hp-cta">
              <Link href="/" className="hp-btn hp-btn--ghost">{t('tarallay.page.back')}</Link>
            </div>
          </div>
        </div>
      </section>

      <TarallayHistory formatDate={formatDate} />
    </div>
  );
}
