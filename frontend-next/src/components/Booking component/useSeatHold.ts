"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '@/services/api';
import { API_BASE_URL } from '@/config';
import { Seat } from '@/types/booking';
import { createSeatKey } from '@/utils/seatKey';
import { secondsUntil, toClientDeadline } from '@/utils/countdown';

export type HoldSeat = Partial<Seat> & Pick<Seat, 'row' | 'seatNumber' | 'section'>;

interface HoldResponse {
    holdId?: string;
    _id?: string;
    expiresAt?: string;
    remainingMs?: number;
    seats?: HoldSeat[];
}

const keyOf = (seat: HoldSeat) => createSeatKey(seat.section || 'main', seat.row, seat.seatNumber);

const sameSeats = (a: Seat[], b: Seat[]) => {
    if (a.length !== b.length) return false;
    const keys = new Set(a.map(keyOf));
    return b.every(seat => keys.has(keyOf(seat)));
};

/** Server-provided price, type and label win; `known` fills in what an older API omits. */
const mergeSeats = (seats: HoldSeat[], serverSeats: HoldSeat[], known: HoldSeat[]): Seat[] => {
    const serverByKey = new Map(serverSeats.map(seat => [keyOf(seat), seat]));
    const knownByKey = new Map(known.map(seat => [keyOf(seat), seat]));
    return seats.map(seat => {
        const key = keyOf(seat);
        const fromServer = serverByKey.get(key);
        const fallback = knownByKey.get(key);
        return {
            ...fallback,
            ...seat,
            section: seat.section || 'main',
            seatType: fromServer?.seatType || seat.seatType || fallback?.seatType || 'standard',
            price: fromServer?.price ?? seat.price ?? fallback?.price ?? 0,
            seatLabel: fromServer?.seatLabel || seat.seatLabel || fallback?.seatLabel
                || `${seat.row}${seat.seatNumber}`,
        } as Seat;
    });
};

const unloadRecordKey = (eventId: string) => `seat-hold-unload:${eventId}`;

/** Seats that were held when this page was last unloaded, if that was moments ago. */
const takeUnloadRecord = (eventId: string): HoldSeat[] => {
    try {
        const raw = sessionStorage.getItem(unloadRecordKey(eventId));
        if (!raw) return [];
        sessionStorage.removeItem(unloadRecordKey(eventId));
        const record = JSON.parse(raw);
        if (!record || !Array.isArray(record.seats) || Date.now() - Number(record.at) > 30_000) return [];
        return record.seats;
    } catch {
        return [];
    }
};

interface UseSeatHoldOptions {
    eventId: string;
    /** A seat change could not be saved; the selection was rolled back to the server state. */
    onSyncError: (message: string | null, status: number | undefined) => void;
    /** The server reports that the hold ran out. */
    onExpired: () => void;
}

/**
 * Keeps the seat selection and the caller's server-side hold in step.
 *
 * The selection updates immediately; requests run one at a time and always aim at
 * the most recent selection, so fast taps collapse into the final state.
 */
export const useSeatHold = ({ eventId, onSyncError, onExpired }: UseSeatHoldOptions) => {
    const [selectedSeats, setSelectedSeats] = useState<Seat[]>([]);
    const [heldSeats, setHeldSeats] = useState<Seat[]>([]);
    const [holdId, setHoldIdState] = useState<string | null>(null);
    const [deadline, setDeadline] = useState<number | null>(null);
    const [secondsLeft, setSecondsLeft] = useState(0);
    const [isSyncing, setIsSyncing] = useState(false);
    const [refreshKey, setRefreshKey] = useState(0);

    const desiredRef = useRef<Seat[]>([]);
    const confirmedRef = useRef<Seat[]>([]);
    const holdIdRef = useRef<string | null>(null);
    const runRef = useRef<Promise<void> | null>(null);
    const failuresRef = useRef(0);
    const mountedRef = useRef(true);
    const callbacksRef = useRef({ onSyncError, onExpired });
    useEffect(() => {
        callbacksRef.current = { onSyncError, onExpired };
    });

    const setSelection = useCallback((seats: Seat[]) => {
        desiredRef.current = seats;
        setSelectedSeats(seats);
    }, []);

    const applyConfirmed = useCallback((id: string | null, seats: Seat[], nextDeadline: number | null) => {
        holdIdRef.current = id;
        confirmedRef.current = seats;
        setHoldIdState(id);
        setHeldSeats(seats);
        setDeadline(nextDeadline);
        if (nextDeadline !== null) setSecondsLeft(secondsUntil(nextDeadline));
    }, []);

    const fetchActiveHold = useCallback(async (): Promise<HoldResponse | null> => {
        const response = await api.get(`/booking/active-hold/${eventId}`);
        const data: HoldResponse | null = response.data?.data ?? null;
        return data && Array.isArray(data.seats) && data.seats.length > 0 ? data : null;
    }, [eventId]);

    const runLoop = useCallback(async () => {
        while (mountedRef.current) {
            const target = desiredRef.current;
            const needsRelease = target.length === 0 && holdIdRef.current !== null;
            if (!needsRelease && sameSeats(target, confirmedRef.current)) return;

            try {
                if (target.length === 0) {
                    if (holdIdRef.current) await api.delete(`/booking/hold-seats/${holdIdRef.current}`);
                    applyConfirmed(null, [], null);
                } else {
                    const response = await api.post('/booking/hold-seats', {
                        eventId,
                        seats: target.map(seat => ({
                            row: seat.row,
                            seatNumber: seat.seatNumber,
                            section: seat.section || 'main',
                        })),
                    });
                    const data: HoldResponse = response.data?.data || {};
                    const id = data.holdId || data._id || null;
                    if (!response.data?.success || !id) throw new Error('Failed to hold seats');
                    if (!mountedRef.current) {
                        // The page was left while this request was in flight.
                        api.delete(`/booking/hold-seats/${id}`).catch(() => { });
                        return;
                    }
                    const merged = mergeSeats(target, data.seats || [], []);
                    applyConfirmed(id, merged, toClientDeadline(data.remainingMs, data.expiresAt));
                    setSelection(mergeSeats(desiredRef.current, data.seats || [], []));
                }
                setRefreshKey(key => key + 1);
            } catch (err) {
                if (!mountedRef.current) return;
                const failure = err as { response?: { status?: number; data?: { message?: string } } };
                failuresRef.current += 1;
                // The server is the authority on what is still held.
                try {
                    const active = await fetchActiveHold();
                    if (active) {
                        applyConfirmed(
                            active.holdId || active._id || null,
                            mergeSeats(active.seats || [], [], confirmedRef.current),
                            toClientDeadline(active.remainingMs, active.expiresAt),
                        );
                    } else {
                        applyConfirmed(null, [], null);
                    }
                } catch {
                    // Unreachable server: keep the last confirmed state.
                }
                setSelection(confirmedRef.current);
                setRefreshKey(key => key + 1);
                callbacksRef.current.onSyncError(failure?.response?.data?.message || null, failure?.response?.status);
                return;
            }
        }
    }, [eventId, applyConfirmed, fetchActiveHold, setSelection]);

    const startSync = useCallback((): Promise<void> => {
        if (!runRef.current) {
            setIsSyncing(true);
            const run = runLoop().finally(() => {
                runRef.current = null;
                setIsSyncing(false);
            });
            runRef.current = run;
        }
        return runRef.current;
    }, [runLoop]);

    const select = useCallback((seats: Seat[]) => {
        setSelection(seats);
        void startSync();
    }, [setSelection, startSync]);

    /** Waits until the server matches the selection. False if a change was rolled back. */
    const flush = useCallback(async (): Promise<boolean> => {
        const failuresBefore = failuresRef.current;
        do {
            await startSync();
        } while (
            mountedRef.current
            && failuresRef.current === failuresBefore
            && !sameSeats(desiredRef.current, confirmedRef.current)
        );
        return failuresRef.current === failuresBefore;
    }, [startSync]);

    /**
     * Restores the hold after a reload. Returns true when seats are held again.
     * The page releases its hold while unloading, so seats recorded at that moment
     * are requested again; a hold that is still alive keeps its original expiry.
     */
    const recover = useCallback(async (active: HoldResponse | null, knownSeats: HoldSeat[]): Promise<boolean> => {
        const activeSeats = active?.seats?.length ? active.seats : [];
        if (active && activeSeats.length > 0) {
            const seats = mergeSeats(activeSeats, [], knownSeats);
            applyConfirmed(active.holdId || active._id || null, seats, toClientDeadline(active.remainingMs, active.expiresAt));
            setSelection(seats);
        }
        const recorded = takeUnloadRecord(eventId);
        const wanted = activeSeats.length > 0 ? activeSeats : recorded;
        if (recorded.length > 0 && wanted.length > 0) {
            // Force one round trip so the response reflects a release that landed late.
            confirmedRef.current = [];
            setSelection(mergeSeats(wanted, [], knownSeats));
            await startSync();
        }
        return confirmedRef.current.length > 0;
    }, [eventId, applyConfirmed, setSelection, startSync]);

    /** Releases the hold and clears the selection. */
    const release = useCallback(async (): Promise<boolean> => {
        setSelection([]);
        return flush();
    }, [setSelection, flush]);

    /** The hold became a booking: stop tracking it, keep the seats for display. */
    const markConverted = useCallback(() => {
        holdIdRef.current = null;
        confirmedRef.current = desiredRef.current;
        setHoldIdState(null);
        setDeadline(null);
    }, []);

    // Visible timer. Reaching zero locally only prompts a check with the server.
    useEffect(() => {
        if (deadline === null) return;
        let checking = false;
        let nextCheckAt = 0;
        let cancelled = false;

        const tick = async () => {
            const remaining = secondsUntil(deadline);
            setSecondsLeft(remaining);
            if (remaining > 0 || checking || runRef.current || Date.now() < nextCheckAt) return;

            checking = true;
            try {
                const active = await fetchActiveHold();
                if (cancelled || runRef.current) return;
                const serverDeadline = active ? toClientDeadline(active.remainingMs, active.expiresAt) : null;
                if (active && (typeof active.remainingMs !== 'number' ? (serverDeadline ?? 0) > Date.now() : active.remainingMs > 0)) {
                    nextCheckAt = Date.now() + 5_000;
                    if (serverDeadline !== null && serverDeadline !== deadline) setDeadline(serverDeadline);
                    return;
                }
                const expiredId = holdIdRef.current;
                if (expiredId) api.delete(`/booking/hold-seats/${expiredId}`).catch(() => { });
                applyConfirmed(null, [], null);
                setSelection([]);
                setRefreshKey(key => key + 1);
                callbacksRef.current.onExpired();
            } catch {
                nextCheckAt = Date.now() + 5_000;
            } finally {
                checking = false;
            }
        };

        void tick();
        const interval = setInterval(() => void tick(), 1000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, [deadline, fetchActiveHold, applyConfirmed, setSelection]);

    // Release the hold when the page is closed or left.
    useEffect(() => {
        mountedRef.current = true;
        const handleBeforeUnload = () => {
            if (!holdIdRef.current) return;
            try {
                sessionStorage.setItem(unloadRecordKey(eventId), JSON.stringify({
                    at: Date.now(),
                    seats: confirmedRef.current,
                }));
            } catch { /* storage unavailable */ }
            fetch(`${API_BASE_URL}/booking/hold-seats/${holdIdRef.current}`, {
                method: 'DELETE',
                credentials: 'same-origin',
                keepalive: true,
            }).catch(() => { });
        };

        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => {
            window.removeEventListener('beforeunload', handleBeforeUnload);
            mountedRef.current = false;
            if (holdIdRef.current) {
                api.delete(`/booking/hold-seats/${holdIdRef.current}`).catch(() => { });
            }
        };
    }, [eventId]);

    const ownSeats = useMemo(() => [...heldSeats, ...selectedSeats], [heldSeats, selectedSeats]);

    return {
        selectedSeats,
        ownSeats,
        holdId,
        holdIdRef,
        deadline,
        secondsLeft,
        isSyncing,
        refreshKey,
        select,
        flush,
        recover,
        release,
        markConverted,
    };
};
