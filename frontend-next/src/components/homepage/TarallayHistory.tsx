'use client';
import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { FiChevronLeft, FiChevronRight } from 'react-icons/fi';
import api from '@/services/api';
import { useLanguage } from '@/contexts/LanguageContext';
import { getImageUrl } from '@/utils/imageHelper';
import type { Event } from '@/types/event';
import ShowPoster from './ShowPoster';
import { eventKey, isLink, type DateFormatter } from './home-utils';

interface TarallayHistoryProps {
  formatDate: DateFormatter;
}

interface HistoryResponse {
  success?: boolean;
  data?: Event[];
}

const SKELETON_ITEMS = [0, 1, 2].map((key) => <li key={key} className="hp-history-item hp-history-item--skeleton" aria-hidden="true" />);

/** The theater team's own plays, newest first. Every poster is shown whole, never cropped. */
const TarallayHistory: React.FC<TarallayHistoryProps> = ({ formatDate }) => {
  const { t, isRTL } = useLanguage();
  // null while loading, an empty list when there is nothing to show.
  const [plays, setPlays] = useState<Event[] | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    let cancelled = false;

    api
      .get<HistoryResponse | Event[]>('/event/tarallay-history')
      .then((response) => {
        if (cancelled) return;
        const body = response.data;
        const list = Array.isArray(body) ? body : body.success ? body.data : undefined;
        setPlays(Array.isArray(list) ? list : []);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('Error fetching Tarallay history:', error);
        setPlays([]);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // "Forward" follows the reading direction, which is leftward in Arabic.
  const scrollPage = (direction: 1 | -1) => {
    const list = listRef.current;
    if (!list) return;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    list.scrollBy({
      left: direction * (isRTL ? -1 : 1) * list.clientWidth * 0.8,
      behavior: reduceMotion ? 'auto' : 'smooth',
    });
  };

  // Nothing to show once loading is over: leave the section out.
  if (plays !== null && plays.length === 0) return null;

  return (
    <section className="hp-section hp-section--history" aria-labelledby="hp-history-title">
      <div className="hp-wrap">
        <div className="hp-section-head">
          <div>
            <h2 id="hp-history-title" className="hp-h2">{t('hp.history.title')}</h2>
            <p className="hp-section-sub">{t('hp.history.subtitle')}</p>
          </div>
          {plays !== null && plays.length > 1 ? (
            <div className="hp-history-nav">
              <button type="button" className="hp-round-btn" onClick={() => scrollPage(-1)} aria-label={t('hp.history.back')}>
                {isRTL ? <FiChevronRight aria-hidden="true" /> : <FiChevronLeft aria-hidden="true" />}
              </button>
              <button type="button" className="hp-round-btn" onClick={() => scrollPage(1)} aria-label={t('hp.history.forward')}>
                {isRTL ? <FiChevronLeft aria-hidden="true" /> : <FiChevronRight aria-hidden="true" />}
              </button>
            </div>
          ) : null}
        </div>

        <ul className="hp-history" ref={listRef} aria-busy={plays === null}>
          {plays === null
            ? SKELETON_ITEMS
            : plays.map((play) => {
                const id = eventKey(play);
                const date = formatDate(play.date);
                return (
                  <li key={id} className="hp-history-item">
                    <Link href={`/events/${id}`} className="hp-history-link">
                      <ShowPoster src={play.image ? getImageUrl(play.image) : null} className="hp-history-img" />
                      <span className="hp-history-caption">
                        <span className="hp-history-title">{play.title}</span>
                        {date ? <span className="hp-history-meta">{`${date.day} ${date.month} ${date.year}`}</span> : null}
                        {play.location ? (
                          <span className="hp-history-meta">{isLink(play.location) ? t('hp.location.map') : play.location}</span>
                        ) : null}
                      </span>
                    </Link>
                  </li>
                );
              })}
        </ul>
      </div>
    </section>
  );
};

export default TarallayHistory;
