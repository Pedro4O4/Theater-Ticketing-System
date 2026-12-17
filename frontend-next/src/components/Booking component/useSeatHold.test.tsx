import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
}));

vi.mock('@/services/api', () => ({
    default: { get: mocks.get, post: mocks.post, delete: mocks.delete },
}));

import { useSeatHold } from './useSeatHold';
import type { Seat } from '@/types/booking';

const seat = (seatNumber: number) => ({
    row: 'A', seatNumber, section: 'main', seatType: 'standard', price: 100, seatLabel: `A${seatNumber}`,
}) as Seat;

const held = (holdId: string, seatNumbers: number[]) => ({
    data: {
        success: true,
        data: {
            holdId,
            remainingMs: 600_000,
            seats: seatNumbers.map(n => ({
                row: 'A', seatNumber: n, section: 'main', seatType: 'vip' as const, price: 250, seatLabel: `A (Left) ${n}`,
            })),
        },
    },
});

const setup = () => {
    const onSyncError = vi.fn();
    const onExpired = vi.fn();
    const view = renderHook(() => useSeatHold({ eventId: 'event-1', onSyncError, onExpired }));
    return { ...view, onSyncError, onExpired };
};

describe('useSeatHold', () => {
    beforeEach(() => {
        sessionStorage.clear();
        mocks.get.mockReset();
        mocks.post.mockReset();
        mocks.delete.mockReset();
        mocks.get.mockResolvedValue({ data: { success: true, data: null } });
        mocks.delete.mockResolvedValue({ data: { success: true } });
    });

    it('holds a seat as soon as it is selected and takes price and label from the server', async () => {
        mocks.post.mockResolvedValue(held('hold-1', [1]));
        const { result } = setup();

        act(() => result.current.select([seat(1)]));

        await waitFor(() => expect(result.current.holdId).toBe('hold-1'));
        expect(mocks.post).toHaveBeenCalledWith('/booking/hold-seats', {
            eventId: 'event-1',
            seats: [{ row: 'A', seatNumber: 1, section: 'main' }],
        });
        expect(result.current.selectedSeats).toEqual([
            expect.objectContaining({ price: 250, seatType: 'vip', seatLabel: 'A (Left) 1' }),
        ]);
        expect(result.current.secondsLeft).toBeGreaterThan(590);
    });

    it('sends one request at a time and finishes with the latest selection', async () => {
        let resolveFirst: (value: unknown) => void = () => { };
        mocks.post
            .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
            .mockResolvedValue(held('hold-1', [1, 2, 3]));
        const { result } = setup();

        act(() => result.current.select([seat(1)]));
        act(() => result.current.select([seat(1), seat(2)]));
        act(() => result.current.select([seat(1), seat(2), seat(3)]));
        expect(mocks.post).toHaveBeenCalledTimes(1);

        let synced: Promise<boolean> = Promise.resolve(false);
        act(() => { synced = result.current.flush(); });
        await act(async () => {
            resolveFirst(held('hold-1', [1]));
            await synced;
        });

        expect(await synced).toBe(true);
        expect(mocks.post).toHaveBeenCalledTimes(2);
        expect(mocks.post).toHaveBeenLastCalledWith('/booking/hold-seats', {
            eventId: 'event-1',
            seats: [1, 2, 3].map(seatNumber => ({ row: 'A', seatNumber, section: 'main' })),
        });
    });

    it('rolls the selection back to the held seats when a seat was taken', async () => {
        mocks.post.mockResolvedValueOnce(held('hold-1', [1]));
        const { result, onSyncError } = setup();

        act(() => result.current.select([seat(1)]));
        await waitFor(() => expect(result.current.holdId).toBe('hold-1'));

        mocks.post.mockRejectedValueOnce({
            response: { status: 400, data: { message: 'One or more seats are no longer available' } },
        });
        mocks.get.mockResolvedValue(held('hold-1', [1]));

        act(() => result.current.select([seat(1), seat(2)]));

        await waitFor(() => expect(onSyncError).toHaveBeenCalledWith('One or more seats are no longer available', 400));
        expect(result.current.selectedSeats.map(s => s.seatNumber)).toEqual([1]);
        expect(result.current.holdId).toBe('hold-1');
    });

    it('releases the hold when the last seat is deselected', async () => {
        mocks.post.mockResolvedValue(held('hold-1', [1]));
        const { result } = setup();

        act(() => result.current.select([seat(1)]));
        await waitFor(() => expect(result.current.holdId).toBe('hold-1'));

        act(() => result.current.select([]));

        await waitFor(() => expect(mocks.delete).toHaveBeenCalledWith('/booking/hold-seats/hold-1'));
        await waitFor(() => expect(result.current.holdId).toBeNull());
    });

    it('releases the hold when the page is left', async () => {
        mocks.post.mockResolvedValue(held('hold-1', [1]));
        const { result, unmount } = setup();

        act(() => result.current.select([seat(1)]));
        await waitFor(() => expect(result.current.holdId).toBe('hold-1'));

        unmount();
        expect(mocks.delete).toHaveBeenCalledWith('/booking/hold-seats/hold-1');
    });

    it('does not release a converted hold when the page is left', async () => {
        mocks.post.mockResolvedValue(held('hold-1', [1]));
        const { result, unmount } = setup();

        act(() => result.current.select([seat(1)]));
        await waitFor(() => expect(result.current.holdId).toBe('hold-1'));

        act(() => result.current.markConverted());
        unmount();
        expect(mocks.delete).not.toHaveBeenCalled();
    });

    it('restores an active hold with its remaining time', async () => {
        const { result } = setup();

        let restored = false;
        await act(async () => {
            restored = await result.current.recover(held('hold-9', [4]).data.data, []);
        });

        expect(restored).toBe(true);
        expect(result.current.holdId).toBe('hold-9');
        expect(result.current.selectedSeats).toEqual([expect.objectContaining({ seatNumber: 4, price: 250 })]);
        expect(mocks.post).not.toHaveBeenCalled();
    });
});
