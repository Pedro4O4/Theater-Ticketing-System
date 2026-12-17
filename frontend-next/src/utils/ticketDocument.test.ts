import { describe, expect, it } from 'vitest';
import { renderTicketDocument } from './ticketDocument';

describe('ticket view document', () => {
    it('shows event and seat text literally, without interpreting it as markup', () => {
        const doc = document.implementation.createHTMLDocument('');
        const title = 'Romeo & Juliet <Act II> "Balcony"';
        renderTicketDocument(doc, {
            title,
            imageSrc: 'data:image/png;base64,iVBORw==',
            imageAlt: 'Seat <b>A</b> "7"',
            noticeTitle: '<i>Save your ticket</i>',
            noticeText: 'Show it at the door & enjoy',
            dir: 'rtl',
        });

        expect(doc.title).toBe(title);
        expect(doc.querySelector('.notice h2')?.textContent).toBe('<i>Save your ticket</i>');
        expect(doc.querySelector('.notice i, .notice b')).toBeNull();
        expect(doc.querySelector('.notice p')?.textContent).toBe('Show it at the door & enjoy');
        expect(doc.querySelector('.notice')?.getAttribute('dir')).toBe('rtl');
        const image = doc.querySelector('img');
        expect(image?.getAttribute('src')).toBe('data:image/png;base64,iVBORw==');
        expect(image?.getAttribute('alt')).toBe('Seat <b>A</b> "7"');
    });

    it('replaces whatever the document contained before', () => {
        const doc = document.implementation.createHTMLDocument('Loading');
        doc.body.append(doc.createTextNode('Generating...'));
        renderTicketDocument(doc, {
            title: 'Ticket', imageSrc: 'data:image/png;base64,AAAA', imageAlt: 'Ticket',
            noticeTitle: 'Ready', noticeText: 'Saved', dir: 'ltr',
        });

        expect(doc.body.textContent).toBe('ReadySaved');
        expect(doc.querySelectorAll('title')).toHaveLength(1);
    });
});
