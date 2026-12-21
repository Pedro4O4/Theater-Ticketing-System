"use client";
import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { FiArrowLeft, FiArrowRight } from 'react-icons/fi';
import api from '@/services/api';
import { useAuth } from '@/auth/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import type { Event } from '@/types/event';
import NextShowTicket from '@/components/homepage/NextShowTicket';
import ShowRow from '@/components/homepage/ShowRow';
import TarallayHistory from '@/components/homepage/TarallayHistory';
import { bodyFont, displayFont } from '@/components/homepage/home-fonts';
import { eventKey, isSoldOut, makeDateFormatter, pickUpcoming } from '@/components/homepage/home-utils';
import '@/components/homepage/home.css';

type LoadState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; events: Event[]; loadedAt: number };

interface ApprovedResponse {
  success?: boolean;
  data?: Event[];
}

const MAX_LISTED_SHOWS = 6;

const STEP_KEYS = ['hp.steps.1', 'hp.steps.2', 'hp.steps.3', 'hp.steps.4'] as const;

const SKELETON_ROWS = [0, 1, 2].map((key) => (
  <li key={key} className="hp-show hp-show--skeleton" aria-hidden="true">
    <span className="hp-skeleton hp-skeleton--date" />
    <span className="hp-skeleton hp-skeleton--poster" />
    <span className="hp-skeleton hp-skeleton--text" />
  </li>
));

const Homepage: React.FC = () => {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const { t, language, isRTL } = useLanguage();

  useEffect(() => {
    let cancelled = false;

    api
      .get<ApprovedResponse | Event[]>('/event/approved')
      .then((response) => {
        if (cancelled) return;
        const body = response.data;
        const events = Array.isArray(body) ? body : body.success ? body.data : undefined;
        if (Array.isArray(events)) {
          setState({ status: 'ready', events, loadedAt: Date.now() });
        } else {
          setState({ status: 'error' });
        }
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('Error fetching events:', error);
        setState({ status: 'error' });
      });

    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = () => {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  };

  const formatDate = useMemo(() => makeDateFormatter(language), [language]);

  const program = useMemo(() => {
    if (state.status !== 'ready') return null;
    const upcoming = pickUpcoming(state.events, state.loadedAt);
    const onSale = upcoming.filter((event) => !isSoldOut(event));
    const featured = onSale[0] ?? upcoming[0] ?? null;
    return {
      featured,
      rest: upcoming.filter((event) => event !== featured).slice(0, MAX_LISTED_SHOWS),
      onSaleCount: onSale.length,
      isEmpty: upcoming.length === 0,
    };
  }, [state]);

  // Same rule as the event cards: guests and regular users can book.
  const canBook = !user || user.role === 'Standard User';
  const showOrganizerBand = !user || user.role === 'Organizer';
  const featured = program?.featured ?? null;

  return (
    <div className={`hp ${displayFont.variable} ${bodyFont.variable}`}>
      <section className="hp-hero" aria-labelledby="hp-hero-title">
        <div className={featured ? 'hp-hero-inner' : 'hp-hero-inner hp-hero-inner--solo'}>
          <div className="hp-hero-copy">
            {/* The team's logo is the way into the team's page. It keeps its own proportions: only the height is set. */}
            <Link href="/tarallay" className="hp-logo-link">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/tarallay-logo.png" alt={t('hp.logo.alt')} width={351} height={498} className="hp-logo" />
              <span className="hp-logo-hint">
                {isRTL ? (
                  <FiArrowRight className="hp-logo-hint-arrow" aria-hidden="true" />
                ) : (
                  <FiArrowLeft className="hp-logo-hint-arrow" aria-hidden="true" />
                )}
                <span>{t('hp.logo.hint')}</span>
              </span>
            </Link>
            <h1 id="hp-hero-title" className="hp-title">{t('hp.hero.title')}</h1>
            <p className="hp-lede">{t('hp.hero.subtitle')}</p>
            <div className="hp-cta">
              <Link href="/events" className="hp-btn hp-btn--brass">{t('hp.hero.browse')}</Link>
              {!authLoading && !isAuthenticated ? (
                <Link href="/register" className="hp-btn hp-btn--ghost">{t('hp.hero.signup')}</Link>
              ) : null}
            </div>
            {program && program.onSaleCount > 0 ? (
              <p className="hp-count">{`${t('hp.hero.onSale')}: ${program.onSaleCount}`}</p>
            ) : null}
          </div>

          {featured ? (
            <NextShowTicket event={featured} canBook={canBook} formatDate={formatDate} />
          ) : state.status === 'loading' ? (
            <div className="hp-ticket hp-ticket--skeleton" aria-hidden="true" />
          ) : null}
        </div>
      </section>

      <section className="hp-section" aria-labelledby="hp-list-title">
        <div className="hp-wrap">
          <div className="hp-section-head">
            <h2 id="hp-list-title" className="hp-h2">{t('hp.list.title')}</h2>
            <Link href="/events" className="hp-link">{t('hp.list.viewAll')}</Link>
          </div>

          {state.status === 'loading' ? (
            <ul className="hp-shows" aria-busy="true">{SKELETON_ROWS}</ul>
          ) : state.status === 'error' ? (
            <div className="hp-notice" role="alert">
              <p>{t('hp.error.body')}</p>
              <button type="button" className="hp-btn hp-btn--line" onClick={retry}>
                {t('hp.error.retry')}
              </button>
            </div>
          ) : program && program.isEmpty ? (
            <div className="hp-notice">
              <h3 className="hp-notice-title">{t('hp.list.empty.title')}</h3>
              <p>{t('hp.list.empty.body')}</p>
              <Link href="/events/previous" className="hp-btn hp-btn--line">{t('hp.list.empty.cta')}</Link>
            </div>
          ) : program && program.rest.length > 0 ? (
            <ul className="hp-shows">
              {program.rest.map((event) => (
                <ShowRow key={eventKey(event)} event={event} canBook={canBook} formatDate={formatDate} />
              ))}
            </ul>
          ) : null}
        </div>
      </section>

      <TarallayHistory formatDate={formatDate} />

      <section className="hp-section hp-section--steps" aria-labelledby="hp-steps-title">
        <div className="hp-wrap">
          <h2 id="hp-steps-title" className="hp-h2">{t('hp.steps.title')}</h2>
          <ol className="hp-steps">
            {STEP_KEYS.map((key, index) => (
              <li key={key} className="hp-step">
                <span className="hp-step-num" aria-hidden="true">{index + 1}</span>
                <h3 className="hp-step-title">{t(`${key}.title`)}</h3>
                <p>{t(`${key}.body`)}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {showOrganizerBand ? (
        <section className="hp-band" aria-labelledby="hp-band-title">
          <div className="hp-band-inner">
            <div>
              <h2 id="hp-band-title" className="hp-h2">{t('hp.org.title')}</h2>
              <p>{t('hp.org.body')}</p>
            </div>
            <Link
              href={user ? '/my-events/new' : '/register'}
              className="hp-btn hp-btn--brass"
            >
              {user ? t('hp.org.create') : t('hp.hero.signup')}
            </Link>
          </div>
        </section>
      ) : null}
    </div>
  );
};

export default Homepage;
