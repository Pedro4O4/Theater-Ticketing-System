'use client';
import React from 'react';
import Link from 'next/link';
import { FiClock, FiMapPin } from 'react-icons/fi';
import { useLanguage } from '@/contexts/LanguageContext';
import { getImageUrl } from '@/utils/imageHelper';
import type { Event } from '@/types/event';
import ShowPoster from './ShowPoster';
import { eventKey, formatPrice, isLink, isSoldOut, lowestPrice, type DateFormatter } from './home-utils';

interface ShowRowProps {
  event: Event;
  canBook: boolean;
  formatDate: DateFormatter;
}

/** One line of the program: date, poster, title and venue, price, and a booking button. */
const ShowRow: React.FC<ShowRowProps> = ({ event, canBook, formatDate }) => {
  const { t } = useLanguage();
  const id = eventKey(event);
  const date = formatDate(event.date);
  const price = lowestPrice(event);
  const remaining = event.remainingTickets ?? 0;
  const soldOut = isSoldOut(event);
  const image = event.image ? getImageUrl(event.image) : null;

  return (
    <li className="hp-show">
      {date ? (
        <time className="hp-show-date" dateTime={event.date}>
          <span className="hp-show-day">{date.day}</span>
          <span className="hp-show-month">{date.month}</span>
        </time>
      ) : (
        <span className="hp-show-date hp-show-date--tba">{t('hp.tba')}</span>
      )}

      <div className="hp-show-poster">
        <ShowPoster src={image} />
      </div>

      <div className="hp-show-info">
        <h3 className="hp-show-title">
          {/* The link is stretched over the whole row; the booking button sits above it. */}
          <Link href={`/events/${id}`} className="hp-show-link">
            {event.title}
          </Link>
        </h3>
        <ul className="hp-show-meta">
          {event.location ? (
            <li>
              <FiMapPin aria-hidden="true" />
              <span>{isLink(event.location) ? t('hp.location.map') : event.location}</span>
            </li>
          ) : null}
          {event.startTime ? (
            <li>
              <FiClock aria-hidden="true" />
              <span>{event.startTime}</span>
            </li>
          ) : null}
        </ul>
      </div>

      <div className="hp-show-foot">
        <div className="hp-show-price">
          {price !== null ? (
            <>
              <span className="hp-show-from">{t('hp.from')}</span>
              <span className="hp-show-amount">
                {price === 0 ? t('hp.free') : `${formatPrice(price)} ${t('hp.currency')}`}
              </span>
            </>
          ) : null}
          {soldOut ? (
            <span className="hp-chip hp-chip--out">{t('card.soldOut')}</span>
          ) : remaining < 20 ? (
            <span className="hp-chip hp-chip--low">{`${remaining} ${t('card.left')}`}</span>
          ) : null}
        </div>

        {!soldOut && canBook ? (
          <Link href={`/bookings/new/${id}`} className="hp-btn hp-btn--line hp-show-book">
            {t('card.bookNow')}
          </Link>
        ) : null}
      </div>
    </li>
  );
};

export default ShowRow;
