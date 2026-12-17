import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('@/services/api', () => ({ default: { get: mocks.get } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/contexts/LanguageContext', () => ({
    useLanguage: () => ({ t: (key: string) => key, isRTL: false }),
}));
vi.mock('react-intersection-observer', () => ({
    useInView: () => ({ ref: () => { }, inView: true }),
}));

import EventCard from './EventCard';
import type { Event } from '@/types/event';

const event = {
    _id: 'event-1',
    title: 'Theater night',
    date: '2999-01-01T20:00:00.000Z',
    hasTheaterSeating: true,
    remainingTickets: 30,
    ticketPrice: 100,
} as unknown as Event;

describe('EventCard seat counts', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        mocks.get.mockReset();
        vi.spyOn(console, 'error').mockImplementation(() => { });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('retries a failing request a bounded number of times with growing delays', async () => {
        mocks.get.mockRejectedValue(new Error('offline'));
        render(<EventCard event={event} />);

        await act(() => vi.advanceTimersByTimeAsync(0));
        expect(mocks.get).toHaveBeenCalledTimes(1);

        await act(() => vi.advanceTimersByTimeAsync(999));
        expect(mocks.get).toHaveBeenCalledTimes(1);
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(mocks.get).toHaveBeenCalledTimes(2);
        await act(() => vi.advanceTimersByTimeAsync(3_000));
        expect(mocks.get).toHaveBeenCalledTimes(3);
        await act(() => vi.advanceTimersByTimeAsync(9_000));
        expect(mocks.get).toHaveBeenCalledTimes(4);

        await act(() => vi.advanceTimersByTimeAsync(600_000));
        expect(mocks.get).toHaveBeenCalledTimes(4);
    });

    it('stops retrying when the card unmounts', async () => {
        mocks.get.mockRejectedValue(new Error('offline'));
        const { unmount } = render(<EventCard event={event} />);

        await act(() => vi.advanceTimersByTimeAsync(0));
        unmount();
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        expect(mocks.get).toHaveBeenCalledTimes(1);
    });
});
