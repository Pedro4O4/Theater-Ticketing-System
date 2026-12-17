"use client";
import { useCallback, useEffect, useRef, useState } from 'react';
import api from '@/services/api';
import { toast } from 'react-toastify';
import type { Html5Qrcode, Html5QrcodeCameraScanConfig } from 'html5-qrcode';

export type ScanSection = 'main' | 'balcony';

interface ScanRequest {
    qrData: string;
    eventId: string;
    section: ScanSection;
    // Identifies one decoded QR, so a repeated delivery of the same request is recognised.
    requestId: string;
}

const SCAN_TIMEOUT_MS = 15_000;
const RETRY_DELAYS_MS = [800, 2000];

export const newScanRequestId = (): string => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
};

/** True when the outcome of the request is unknown: no response, a timeout or a gateway error. */
export const isRetryableScanError = (error: unknown): boolean => {
    const response = (error as { response?: { status: number } } | null)?.response;
    return !response || [502, 503, 504].includes(response.status);
};

const rejectsRequestId = (error: unknown): boolean => {
    const response = (error as { response?: { status: number; data?: { message?: unknown } } } | null)?.response;
    return response?.status === 400 && String(response.data?.message ?? '').includes('requestId should not exist');
};

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Sends one scan, repeating it with the same requestId while the outcome is unknown. */
export async function submitScan<T>(request: ScanRequest, delays: readonly number[] = RETRY_DELAYS_MS): Promise<T> {
    let body: object = request;
    for (let attempt = 0; ; attempt++) {
        try {
            const response = await api.post('/tickets/scan', body, {
                timeout: SCAN_TIMEOUT_MS,
                validateStatus: (status: number) => status === 201 || status === 409,
            });
            return response.data as T;
        } catch (error) {
            if (body === request && rejectsRequestId(error)) {
                // A backend from before requestId existed; frontend and backend deploy separately.
                const { qrData, eventId, section } = request;
                body = { qrData, eventId, section };
                attempt--;
                continue;
            }
            if (!isRetryableScanError(error) || attempt >= delays.length) throw error;
            await wait(delays[attempt]);
        }
    }
}

interface UseTicketScannerOptions<T> {
    elementId: string;
    eventId: string;
    section: ScanSection;
    qrbox: Html5QrcodeCameraScanConfig['qrbox'];
    onResult: (result: T) => void;
}

const releaseCamera = async (scanner: Html5Qrcode) => {
    try {
        // 2 = scanning, 3 = paused
        const state = scanner.getState();
        if (state === 2 || state === 3) await scanner.stop();
        scanner.clear();
    } catch (err) {
        console.error('Error stopping scanner:', err);
    }
};

export function useTicketScanner<T extends { isFree: boolean }>(options: UseTicketScannerOptions<T>) {
    const [isScanning, setIsScanning] = useState(false);
    const [isVerifying, setIsVerifying] = useState(false);
    const [scanResult, setScanResult] = useState<T | null>(null);
    const [scanError, setScanError] = useState<string | null>(null);
    const [canRetry, setCanRetry] = useState(false);

    const optionsRef = useRef(options);
    useEffect(() => {
        optionsRef.current = options;
    });

    const scannerRef = useRef<Html5Qrcode | null>(null);
    // Incremented on every start and stop; async work from an older session is discarded.
    const sessionRef = useRef(0);
    const startingRef = useRef(false);
    const processingRef = useRef(false);
    const verifyingRef = useRef(false);
    const pendingRef = useRef<ScanRequest | null>(null);

    const stopScanner = useCallback(async () => {
        sessionRef.current++;
        const scanner = scannerRef.current;
        scannerRef.current = null;
        setIsScanning(false);
        // A camera that is still starting is released by startScanner once it is ready.
        if (scanner && !startingRef.current) await releaseCamera(scanner);
    }, []);

    const verify = useCallback(async (request: ScanRequest) => {
        if (verifyingRef.current) return;
        verifyingRef.current = true;
        processingRef.current = true;
        pendingRef.current = request;
        setIsVerifying(true);
        setScanError(null);
        setCanRetry(false);
        try {
            const result = await submitScan<T>(request);
            pendingRef.current = null;
            setScanResult(result);
            optionsRef.current.onResult(result);
            if (result.isFree) {
                toast.success('Valid ticket! Seat is free.');
            } else {
                toast.warning('This ticket was already scanned!');
            }
        } catch (err) {
            const retryable = isRetryableScanError(err);
            if (!retryable) pendingRef.current = null;
            const msg = retryable
                ? 'No answer from the server. Check the connection, then retry this ticket.'
                : (err as { response?: { data?: { message?: string } } }).response?.data?.message || 'Failed to verify QR code';
            setScanError(msg);
            setCanRetry(retryable);
            toast.error(msg);
        } finally {
            verifyingRef.current = false;
            setIsVerifying(false);
        }
    }, []);

    const startScanner = useCallback(async () => {
        if (verifyingRef.current || startingRef.current || scannerRef.current) return;
        startingRef.current = true;
        const session = ++sessionRef.current;
        pendingRef.current = null;
        processingRef.current = false;
        setScanResult(null);
        setScanError(null);
        setCanRetry(false);
        setIsScanning(true);

        let scanner: Html5Qrcode | null = null;
        try {
            // Dynamic import to avoid SSR issues
            const { Html5Qrcode } = await import('html5-qrcode');
            // Wait for the DOM element to be available
            await wait(100);
            if (session !== sessionRef.current) return;

            const { elementId, qrbox } = optionsRef.current;
            if (!document.getElementById(elementId)) {
                throw new Error('Scanner element not found');
            }

            scanner = new Html5Qrcode(elementId);
            scannerRef.current = scanner;

            await scanner.start(
                { facingMode: 'environment' },
                { fps: 10, qrbox },
                (decodedText) => {
                    if (session !== sessionRef.current || processingRef.current) return;
                    processingRef.current = true;
                    const request: ScanRequest = {
                        qrData: decodedText,
                        eventId: optionsRef.current.eventId,
                        section: optionsRef.current.section,
                        requestId: newScanRequestId(),
                    };
                    void verify(request);
                    void stopScanner();
                },
                () => { },
            );

            startingRef.current = false;
            if (session !== sessionRef.current) await releaseCamera(scanner);
        } catch (err) {
            console.error('Scanner error:', err);
            if (scanner && scannerRef.current === scanner) scannerRef.current = null;
            if (session === sessionRef.current) {
                setScanError(err instanceof Error && err.message ? err.message : 'Failed to start camera. Please allow camera access.');
                setIsScanning(false);
            }
        } finally {
            startingRef.current = false;
        }
    }, [stopScanner, verify]);

    const retryScan = useCallback(() => {
        if (pendingRef.current) void verify(pendingRef.current);
    }, [verify]);

    const resetScan = useCallback(() => {
        if (verifyingRef.current) return;
        pendingRef.current = null;
        processingRef.current = false;
        setScanResult(null);
        setScanError(null);
        setCanRetry(false);
    }, []);

    useEffect(() => {
        return () => {
            void stopScanner();
        };
    }, [stopScanner]);

    return {
        isScanning, isVerifying, scanResult, scanError, canRetry,
        startScanner, stopScanner, retryScan, resetScan,
    };
}
