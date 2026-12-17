import { describe, expect, it } from 'vitest';
import { formatCountdown, secondsUntil, toClientDeadline } from './countdown';
import { findActiveUnpaidBookings } from './unpaidBooking';

const now = Date.parse('2026-10-03T12:00:00Z');

describe('countdown helpers', () => {
    it('builds the deadline from the remaining time, independent of the server clock', () => {
        expect(toClientDeadline(90_000, '2000-01-01T00:00:00Z', now)).toBe(now + 90_000);
        expect(toClientDeadline(-5_000, undefined, now)).toBe(now);
    });

    it('has no deadline when the server says there is none', () => {
        expect(toClientDeadline(null, '2026-10-03T13:00:00Z', now)).toBeNull();
    });

    it('falls back to the expiry timestamp for responses without a remaining time', () => {
        expect(toClientDeadline(undefined, '2026-10-03T13:00:00Z', now)).toBe(now + 3_600_000);
    });

    it('never counts below zero', () => {
        expect(secondsUntil(now - 10_000, now)).toBe(0);
    });

    it('shows hours once more than an hour remains', () => {
        expect(formatCountdown(65)).toBe('1:05');
        expect(formatCountdown(3_599)).toBe('59:59');
        expect(formatCountdown(3_600 + 2 * 60 + 3)).toBe('1:02:03');
        expect(formatCountdown(25 * 3_600)).toBe('25:00:00');
    });

    it('uses pendingRemainingMs for unpaid bookings when the API provides it', () => {
        const [booking] = findActiveUnpaidBookings([
            { _id: 'b1', status: 'pending', pendingRemainingMs: 120_000, pendingExpiresAt: '2026-10-03T11:00:00Z' },
        ], now);
        expect(booking?.deadline).toBe(now + 120_000);
        expect(findActiveUnpaidBookings([
            { _id: 'b2', status: 'pending', pendingRemainingMs: 0, pendingExpiresAt: '2026-10-03T13:00:00Z' },
        ], now)).toEqual([]);
    });
});
