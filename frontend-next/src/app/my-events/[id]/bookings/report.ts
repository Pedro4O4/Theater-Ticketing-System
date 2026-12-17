import { createSeatKey } from '@/utils/seatKey';

interface ReportSeat {
    section?: string;
    row: string;
    seatNumber: number;
    seatLabel?: string;
    attendeeFirstName?: string;
    attendeeLastName?: string;
    attendeePhone?: string;
}

interface ReportBooking {
    status: string;
    selectedSeats?: ReportSeat[];
}

const FORMULA_PREFIX = /^[=+\-@\t\r]/;
// An international phone number starts with "+" but contains nothing a spreadsheet can evaluate.
const PLAIN_PHONE_NUMBER = /^\+\d[\d ]*$/;

/** Makes a spreadsheet display the value as text instead of reading it as a formula. */
export const neutralizeSpreadsheetValue = (value: string) =>
    FORMULA_PREFIX.test(value) && !PLAIN_PHONE_NUMBER.test(value) ? `'${value}` : value;

export const toCsvCell = (value: unknown) =>
    `"${neutralizeSpreadsheetValue(String(value ?? '')).replace(/"/g, '""')}"`;

const keyOf = (seat: ReportSeat) => createSeatKey(seat.section || 'main', seat.row, seat.seatNumber);

/**
 * One row per seat: [seat label, first name, last name, phone, status].
 * The label (including the side) is the stored one. A seat whose only history is a
 * rejected booking is left out; a seat held by an active booking is always listed.
 */
export const buildTheaterReportRows = (
    layoutSeats: ReportSeat[],
    bookings: ReportBooking[],
): string[][] => {
    const active = new Map<string, { seat: ReportSeat; status: string }>();
    const rejected = new Set<string>();

    for (const booking of bookings) {
        for (const seat of booking.selectedSeats || []) {
            if (booking.status === 'confirmed' || booking.status === 'pending') {
                active.set(keyOf(seat), {
                    seat,
                    status: booking.status === 'confirmed' ? 'Confirmed' : 'Pending',
                });
            } else if (booking.status === 'rejected') {
                rejected.add(keyOf(seat));
            }
        }
    }

    return layoutSeats
        .filter(seat => active.has(keyOf(seat)) || !rejected.has(keyOf(seat)))
        .sort((a, b) => {
            const sectionA = a.section || 'main';
            const sectionB = b.section || 'main';
            if (sectionA !== sectionB) return sectionA === 'main' ? -1 : 1;
            if (a.row !== b.row) return a.row.localeCompare(b.row, 'en', { numeric: true });
            return a.seatNumber - b.seatNumber;
        })
        .map(seat => {
            const info = active.get(keyOf(seat));
            return [
                info?.seat.seatLabel || seat.seatLabel || `${seat.row}${seat.seatNumber}`,
                info?.seat.attendeeFirstName || '',
                info?.seat.attendeeLastName || '',
                info?.seat.attendeePhone || '',
                info ? info.status : 'Free',
            ];
        });
};

export const buildTheaterReportCsv = (eventTitle: string, rows: string[][]) => {
    const headers = ['Seat', 'First Name', 'Last Name', 'Phone Number', 'Status'];
    return '﻿' + [
        `"Event:",${toCsvCell(eventTitle)}`,
        '"Theater Seating Report (Active & Free Chairs)"',
        '',
        headers.join(','),
        ...rows.map(row => row.map(toCsvCell).join(',')),
    ].join('\n');
};
