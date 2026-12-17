import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({ post: vi.fn() }));
const camera = vi.hoisted(() => ({
    created: 0,
    decode: null as null | ((text: string) => void),
}));

vi.mock('@/services/api', () => ({ default: apiMocks }));
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('html5-qrcode', () => ({
    Html5Qrcode: class {
        constructor() { camera.created++; }
        async start(_camera: unknown, _config: unknown, onDecode: (text: string) => void) {
            camera.decode = onDecode;
        }
        getState() { return 2; }
        async stop() {}
        clear() {}
    },
}));

import { isRetryableScanError, submitScan, useTicketScanner } from './useTicketScanner';

const request = { qrData: 'ticket', eventId: 'event-1', section: 'main' as const, requestId: 'request-1' };
const success = { data: { isFree: true, message: 'ok' } };

describe('submitScan', () => {
    beforeEach(() => {
        apiMocks.post.mockReset();
    });

    it('repeats a request that got no answer with the same requestId', async () => {
        apiMocks.post
            .mockRejectedValueOnce({ code: 'ECONNABORTED' })
            .mockResolvedValueOnce(success);

        await expect(submitScan(request, [0])).resolves.toEqual(success.data);

        expect(apiMocks.post).toHaveBeenCalledTimes(2);
        expect(apiMocks.post.mock.calls.map(call => call[1].requestId)).toEqual(['request-1', 'request-1']);
    });

    it('does not repeat a request the server answered with a refusal', async () => {
        apiMocks.post.mockImplementation(async () => {
            throw Object.assign(new Error('Bad Request'), {
                response: { status: 400, data: { message: 'The event has not started yet' } },
            });
        });

        await expect(submitScan(request, [0, 0])).rejects.toMatchObject({ response: { status: 400 } });
        expect(apiMocks.post).toHaveBeenCalledTimes(1);
    });

    it('classifies missing responses and gateway errors as retryable', () => {
        expect(isRetryableScanError({})).toBe(true);
        expect(isRetryableScanError({ response: { status: 504 } })).toBe(true);
        expect(isRetryableScanError({ response: { status: 404 } })).toBe(false);
    });
});

describe('useTicketScanner', () => {
    beforeEach(() => {
        apiMocks.post.mockReset();
        camera.created = 0;
        camera.decode = null;
        document.body.innerHTML = '<div id="test-reader"></div>';
    });

    const setup = () => renderHook(() => useTicketScanner<{ isFree: boolean }>({
        elementId: 'test-reader',
        eventId: 'event-1',
        section: 'main',
        qrbox: { width: 250, height: 250 },
        onResult: () => {},
    }));

    it('opens one camera even if the button is pressed twice', async () => {
        const { result } = setup();
        await act(async () => {
            await Promise.all([result.current.startScanner(), result.current.startScanner()]);
        });
        expect(camera.created).toBe(1);
    });

    it('stays in the verifying state, with the camera blocked, until the server answers', async () => {
        let answer: (value: unknown) => void = () => {};
        apiMocks.post.mockReturnValue(new Promise(resolve => { answer = resolve; }));
        const { result } = setup();
        await act(async () => { await result.current.startScanner(); });

        act(() => { camera.decode?.('TICKET-v2-abc'); });
        expect(result.current.isVerifying).toBe(true);

        await act(async () => { await result.current.startScanner(); });
        expect(camera.created).toBe(1);

        act(() => { camera.decode?.('TICKET-v2-abc'); });
        expect(apiMocks.post).toHaveBeenCalledTimes(1);
        expect(typeof apiMocks.post.mock.calls[0][1].requestId).toBe('string');

        await act(async () => { answer(success); });
        await waitFor(() => expect(result.current.isVerifying).toBe(false));
        expect(result.current.scanResult).toEqual(success.data);
    });
});
