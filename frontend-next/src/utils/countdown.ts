/**
 * Converts a deadline reported by the API into a timestamp on this device's clock.
 *
 * `remainingMs` is measured on the server, so it is preferred: the device clock may
 * be minutes off. The absolute `expiresAt` is only used when the API did not send a
 * remaining duration at all. An explicit `null` means there is no running deadline.
 */
export const toClientDeadline = (
    remainingMs: number | null | undefined,
    expiresAt?: string | Date | null,
    now: number = Date.now(),
): number | null => {
    if (remainingMs === null) return null;
    if (typeof remainingMs === 'number' && Number.isFinite(remainingMs)) {
        return now + Math.max(0, remainingMs);
    }
    if (!expiresAt) return null;
    const parsed = new Date(expiresAt).getTime();
    return Number.isFinite(parsed) ? parsed : null;
};

export const secondsUntil = (deadline: number, now: number = Date.now()): number =>
    Math.max(0, Math.ceil((deadline - now) / 1000));

/** `4:05` below one hour, `1:30:00` from one hour up. */
export const formatCountdown = (totalSeconds: number): string => {
    const safe = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const seconds = String(safe % 60).padStart(2, '0');
    return hours > 0
        ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
        : `${minutes}:${seconds}`;
};
