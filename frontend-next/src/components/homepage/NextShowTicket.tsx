'use client';
import React from 'react';
import Link from 'next/link';
import { FiClock, FiMapPin } from 'react-icons/fi';
import { useLanguage } from '@/contexts/LanguageContext';
import { getImageUrl } from '@/utils/imageHelper';
import type { Event } from '@/types/event';
import ShowPoster from './ShowPoster';
import { eventKey, formatPrice, isLink, isSoldOut, lowestPrice, type DateFormatter } from './home-utils';

interface NextShowTicketProps {
  event: Event;
  canBook: boolean;
  formatDate: DateFormatter;
}

/** The next show, drawn as a paper ticket with a tear-off stub. */
const NextShowTicket: React.FC<NextShowTicketProps> = ({ event, canBook, formatDate }) => {
  const { t } = useLanguage();
  const id = eventKey(event);
  const date = formatDate(event.date);
  const price = lowestPrice(event);
  const soldOut = isSoldOut(event);
  const image = event.image ? getImageUrl(event.image) : null;

  return (
    <article className="hp-ticket">
      <div className="hp-ticket-main">
        <div className="hp-ticket-poster">
          <ShowPoster src={image} priority />
          <span className="hp-ticket-badge">{t('hp.ticket.next')}</span>
        </div>
        <div className="hp-ticket-body">
          <h2 className="hp-ticket-title">{event.title}</h2>
          <ul className="hp-ticket-meta">
            {event.location ? (
              <li>
                <FiMapPin aria-hidden="true" />
                <span>{isLink(event.location) ? t('hp.location.map') : event.location}</span>
              </li>
            ) : null}
            {event.startTime ? (
              <li>
                <FiClock aria-hidden="true" />
                {/* Times stay left to right, even inside Arabic text. */}
                <span dir="ltr">{event.endTime ? `${event.startTime} – ${event.endTime}` : event.startTime}</span>
              </li>
            ) : null}
          </ul>
        </div>
      </div>

      <div className="hp-ticket-stub">
        <div className="hp-ticket-facts">
          {date ? (
            <time className="hp-ticket-date" dateTime={event.date}>
              <span className="hp-ticket-day">{date.day}</span>
              <span className="hp-ticket-month">
                {date.month}
                <span className="hp-ticket-weekday">{date.weekday}</span>
              </span>
            </time>
          ) : (
            <span className="hp-ticket-tba">{t('hp.tba')}</span>
          )}
          {price !== null ? (
            <p className="hp-ticket-price">
              <span className="hp-ticket-from">{t('hp.from')}</span>
              <span className="hp-ticket-amount">
                {price === 0 ? t('hp.free') : `${formatPrice(price)} ${t('hp.currency')}`}
              </span>
            </p>
          ) : null}
        </div>

        <div className="hp-ticket-actions">
          {soldOut ? (
            <span className="hp-ticket-soldout">{t('card.soldOut')}</span>
          ) : canBook ? (
            <Link href={`/bookings/new/${id}`} className="hp-btn hp-btn--velvet">
              {t('card.bookNow')}
            </Link>
          ) : null}
          <Link href={`/events/${id}`} className="hp-btn hp-btn--ink">
            {t('card.details')}
          </Link>
        </div>
      </div>
    </article>
  );
};

export default NextShowTicket;
