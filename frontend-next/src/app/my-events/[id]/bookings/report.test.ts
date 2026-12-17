import { describe, expect, it } from 'vitest';
import { buildTheaterReportCsv, buildTheaterReportRows, neutralizeSpreadsheetValue, toCsvCell } from './report';

const seat = (row: string, seatNumber: number, extra: object = {}) => ({ section: 'main', row, seatNumber, ...extra });

describe('theater report rows', () => {
    it('uses the stored seat label, including its side', () => {
        const rows = buildTheaterReportRows(
            [seat('A', 7, { seatLabel: 'A (Right Side) 7' }), seat('A', 20, { seatLabel: 'A (Left Side) 20' })],
            [{ status: 'confirmed', selectedSeats: [seat('A', 7, { seatLabel: 'A (Right Side) 7', attendeeFirstName: 'Mona' })] }],
        );
        expect(rows).toEqual([
            ['A (Right Side) 7', 'Mona', '', '', 'Confirmed'],
            ['A (Left Side) 20', '', '', '', 'Free'],
        ]);
    });

    it('lists a seat that is actively booked even if an older booking for it was rejected', () => {
        const rows = buildTheaterReportRows(
            [seat('B', 3)],
            [
                { status: 'rejected', selectedSeats: [seat('B', 3)] },
                { status: 'confirmed', selectedSeats: [seat('B', 3, { attendeeFirstName: 'Omar' })] },
            ],
        );
        expect(rows).toEqual([['B3', 'Omar', '', '', 'Confirmed']]);
    });

    it('leaves out a seat whose only booking was rejected', () => {
        expect(buildTheaterReportRows([seat('B', 3)], [{ status: 'rejected', selectedSeats: [seat('B', 3)] }])).toEqual([]);
    });

    it('sorts main before balcony, then by row and seat number', () => {
        const rows = buildTheaterReportRows(
            [{ section: 'balcony', row: 'BALC-A', seatNumber: 1 }, seat('R27', 2), seat('R3', 10), seat('R3', 2)],
            [],
        );
        expect(rows.map(row => row[0])).toEqual(['R32', 'R310', 'R272', 'BALC-A1']);
    });
});

describe('CSV cells', () => {
    it.each(['=1+1', '+cmd', '-cmd', '@cmd', '\tvalue'])('marks %j as text', (value) => {
        expect(neutralizeSpreadsheetValue(value)).toBe(`'${value}`);
    });

    it.each(['Mona', '01012345678', '+20 101 234 5678', 'A (Right Side) 7', ''])('leaves %j unchanged', (value) => {
        expect(neutralizeSpreadsheetValue(value)).toBe(value);
    });

    it('escapes quotes after neutralizing', () => {
        expect(toCsvCell('="x"')).toBe(`"'=""x"""`);
    });

    it('neutralizes the event title and attendee values in the file', () => {
        const csv = buildTheaterReportCsv('=Gala', [['A (Left Side) 1', '@name', 'Last', '', 'Pending']]);
        expect(csv).toContain(`"Event:","'=Gala"`);
        expect(csv).toContain(`"A (Left Side) 1","'@name","Last","","Pending"`);
    });
});
