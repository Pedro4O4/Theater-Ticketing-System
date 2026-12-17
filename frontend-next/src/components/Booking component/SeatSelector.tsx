"use client";
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import api from '@/services/api';
import { motion, AnimatePresence } from 'framer-motion';
import {
    FiUsers, FiDollarSign, FiCheck, FiX, FiAlertCircle,
    FiChevronUp, FiLoader, FiChevronsUp, FiChevronsDown,
    FiMinus, FiPlus
} from 'react-icons/fi';
import { Theater } from '@/types/theater';
import { Seat, SeatPricing } from '@/types/booking';
import './SeatSelector.css';

// Match TheaterDesigner colors for consistency
const SEAT_TYPE_COLORS: Record<string, { bg: string; border: string; label: string }> = {
    standard: { bg: '#6B7280', border: '#94A3B8', label: 'Standard' },
    vip: { bg: '#F59E0B', border: '#FCD34D', label: 'VIP' },
    premium: { bg: '#6366F1', border: '#A5B4FC', label: 'Premium' },
    wheelchair: { bg: '#0EA5E9', border: '#7DD3FC', label: 'Wheelchair' }
};

interface SeatSelectorProps {
    eventId: string;
    onSeatsSelected?: (seats: Seat[], totalPrice: number) => void;
    maxSeats?: number;
    readOnly?: boolean;
    highlightedSeats?: { row: string; seatNumber: number; section: string }[];
    isRTL?: boolean;
    initialSeatsData?: any;
    /**
     * Controlled selection. When provided, the parent owns the selection and
     * `onSeatsSelected` is called with the requested next selection on each click.
     */
    selectedSeats?: Seat[];
    /** Seats held by the current user: the API reports them as pending, but not to this user. */
    ownSeats?: { row: string; seatNumber: number; section: string }[];
    /** Changing this value refetches availability immediately. */
    refreshKey?: number;
    /** Temporarily blocks seat changes. */
    disabled?: boolean;
}

const slotKey = (seat: { section?: string; row: string; seatNumber: number }) =>
    `${seat.section}-${seat.row}-${seat.seatNumber}`;

// Below this scale a 32px seat renders under 28px, which is hard to hit with a finger.
const COMFORTABLE_SCALE = 0.875;
const FIRST_ZOOM_SCALE = 0.95;
const MAX_ZOOM_SCALE = 1.6;
const ZOOM_STEP = 1.3;

const SeatSelector: React.FC<SeatSelectorProps> = ({
    eventId,
    onSeatsSelected,
    maxSeats = 10,
    readOnly = false,
    highlightedSeats = [],
    isRTL = false,
    initialSeatsData,
    selectedSeats: controlledSeats,
    ownSeats,
    refreshKey = 0,
    disabled = false,
}) => {
    const [loading, setLoading] = useState(!initialSeatsData);
    const [error, setError] = useState<string | null>(null);
    const [theaterData, setTheaterData] = useState<Theater | null>(initialSeatsData?.theater || null);
    const [seats, setSeats] = useState<Seat[]>(initialSeatsData?.seats || []);
    const [seatPricing, setSeatPricing] = useState<SeatPricing[]>(initialSeatsData?.seatPricing || []);
    const [internalSeats, setSelectedSeats] = useState<Seat[]>([]);
    const isControlled = controlledSeats !== undefined;
    const selectedSeats = controlledSeats ?? internalSeats;
    const [scale, setScale] = useState(1);
    // null = the whole hall fits the screen; a number = user-chosen zoom level.
    const [zoom, setZoom] = useState<number | null>(null);
    const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 });
    const [activeSection, setActiveSection] = useState<'main' | 'balcony'>('main');
    const containerRef = React.useRef<HTMLDivElement>(null);
    const viewportRef = React.useRef<HTMLDivElement>(null);

    // Seats this user just released keep reading as free until a fetch that
    // started after the release has answered.
    const fetchSeq = React.useRef(0);
    const appliedSeq = React.useRef(0);
    const previousOwnKeys = React.useRef<Set<string>>(new Set());
    const releasedAt = React.useRef<Map<string, number>>(new Map());
    const [releasedKeys, setReleasedKeys] = useState<Set<string>>(new Set());

    const ownKeys = useMemo(() => new Set((ownSeats ?? []).map(slotKey)), [ownSeats]);

    React.useLayoutEffect(() => {
        let changed = false;
        previousOwnKeys.current.forEach(key => {
            if (!ownKeys.has(key)) {
                releasedAt.current.set(key, fetchSeq.current);
                changed = true;
            }
        });
        ownKeys.forEach(key => {
            if (releasedAt.current.delete(key)) changed = true;
        });
        previousOwnKeys.current = ownKeys;
        if (changed) setReleasedKeys(new Set(releasedAt.current.keys()));
    }, [ownKeys]);

    // Seed from the page's eager request, then keep polling server authority.
    // An initial snapshot must never disable live availability updates.
    useEffect(() => {
        if (!initialSeatsData) return;
        setTheaterData(initialSeatsData.theater || null);
        setSeats(initialSeatsData.seats || []);
        setSeatPricing(initialSeatsData.seatPricing || []);
        setLoading(false);
        setError(null);
    }, [eventId, initialSeatsData]);

    // Fetch seat availability
    const fetchSeats = useCallback(async (isPoll = false) => {
        // `loading` already starts true when there is no initial snapshot.
        const seq = ++fetchSeq.current;
        try {
            const response = await api.get<any>(`/booking/event/${eventId}/seats`);

            // An older response must not overwrite a newer one.
            if (response.data.success && seq > appliedSeq.current) {
                appliedSeq.current = seq;
                const data = response.data.data;
                setTheaterData(data.theater);

                // Atomic update to prevent jerky UI
                setSeats(data.seats);
                setSeatPricing(data.seatPricing);
                let releasedChanged = false;
                releasedAt.current.forEach((releaseSeq, key) => {
                    if (seq > releaseSeq) {
                        releasedAt.current.delete(key);
                        releasedChanged = true;
                    }
                });
                if (releasedChanged) setReleasedKeys(new Set(releasedAt.current.keys()));
                // Do not leave a stale, newly unavailable seat selected in the UI.
                // A controlled selection is backed by a server hold and is reconciled by the parent.
                setSelectedSeats((previous) => previous.filter((selected) => {
                    const current = data.seats.find((seat: Seat) =>
                        seat.section === selected.section &&
                        seat.row === selected.row &&
                        seat.seatNumber === selected.seatNumber,
                    );
                    return current && !current.isBooked && !current.isPending && current.isActive;
                }));
            }
        } catch (err: any) {
            console.error('Error fetching seats:', err);
            if (!isPoll) setError(err.response?.data?.message || 'Failed to load seats');
        } finally {
            if (!isPoll) setLoading(false);
        }
    }, [eventId]);

    const lastRefreshKey = React.useRef(refreshKey);
    useEffect(() => {
        if (lastRefreshKey.current === refreshKey) return;
        lastRefreshKey.current = refreshKey;
        void fetchSeats(true);
    }, [refreshKey, fetchSeats]);

    useEffect(() => {
        if (!initialSeatsData) {
            void Promise.resolve().then(() => fetchSeats());
        }

        // Implement Polling to prevent "Ghost" seats
        const pollInterval = setInterval(() => {
            if (!readOnly) {
                fetchSeats(true);
            }
        }, 10000); // 10 seconds

        return () => clearInterval(pollInterval);
    }, [fetchSeats, initialSeatsData, readOnly]);

    // Group seats by SECTION and ROW for easy lookup
    const seatMap = useMemo(() => {
        const map = new Map<string, Seat>();
        seats.forEach(seat => {
            const key = `${seat.section}-${seat.row}-${seat.seatNumber}`;
            map.set(key, seat);
        });
        return map;
    }, [seats]);

    // Helpers
    const getHCorridorCount = useCallback((section: string, rowIndex: number) => {
        return theaterData?.layout?.hCorridors?.[`${section}-h-${rowIndex}`] || 0;
    }, [theaterData]);

    const getVCorridorCount = useCallback((section: string, colIndex: number) => {
        return theaterData?.layout?.vCorridors?.[`${section}-v-${colIndex}`] || 0;
    }, [theaterData]);

    const generateRowLabels = useCallback((count: number, prefix: string = '') => {
        return Array.from({ length: count }, (_, i) =>
            prefix + String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : '')
        );
    }, []);

    const getOrderedRowLabels = useCallback((section: 'main' | 'balcony') => {
        if (!theaterData) return [];
        const floor = section === 'balcony' ? theaterData.layout.balcony : theaterData.layout.mainFloor;
        if (!floor) return [];

        // The backend validates against the configured labels. Re-generating labels here
        // caused valid custom layouts (and some balconies) to render as empty seats.
        const labels = Array.isArray(floor.rowLabels) && floor.rowLabels.length > 0
            ? floor.rowLabels.map(String).slice(0, floor.rows)
            : generateRowLabels(floor.rows, section === 'balcony' ? 'BALC-' : '');
        const stagePos = theaterData.layout.stage?.position || 'top';

        return stagePos === 'bottom' ? [...labels].reverse() : labels;
    }, [theaterData, generateRowLabels]);

    const getSeatSide = useCallback(
        (section: 'main' | 'balcony', seatNumber: number): 'Left Side' | 'Right Side' => {
            if (!theaterData) return 'Left Side';
            const floor =
                section === 'balcony'
                    ? theaterData.layout.balcony
                    : theaterData.layout.mainFloor;
            const seatsPerRow = floor?.seatsPerRow || 0;
            if (!seatsPerRow) return 'Left Side';

            const stagePos = (theaterData.layout.stage?.position || 'top') as
                | 'top'
                | 'bottom';
            const mid = (seatsPerRow + 1) / 2;
            const isLogicalLeft = seatNumber <= mid;

            if (stagePos === 'top') {
                return isLogicalLeft ? 'Left Side' : 'Right Side';
            }
            return isLogicalLeft ? 'Right Side' : 'Left Side';
        },
        [theaterData],
    );

    // Handle seat click
    const handleSeatClick = useCallback((seat: Seat) => {
        if (readOnly || disabled) return;
        const key = slotKey(seat);
        const isMine = ownKeys.has(key) || releasedKeys.has(key);
        const isCurrentlySelected = selectedSeats.some(s => slotKey(s) === key);
        if (!isCurrentlySelected && !isMine && (seat.isBooked || seat.isPending || !seat.isActive)) return;

        const toggle = (prev: Seat[]) => {
            if (prev.some(s => slotKey(s) === key)) {
                return prev.filter(s => slotKey(s) !== key);
            }
            if (prev.length >= maxSeats || !seat.isActive) return prev;

            // The label comes from the API; the local form is only a fallback.
            const side = getSeatSide(seat.section as 'main' | 'balcony', seat.seatNumber);
            const seatLabel = seat.seatLabel || `${seat.row} (${side}) ${seat.seatNumber}`;
            return [...prev, { ...seat, seatLabel }];
        };

        if (controlledSeats !== undefined) {
            const next = toggle(controlledSeats);
            if (next !== controlledSeats) {
                onSeatsSelected?.(next, next.reduce((sum, s) => sum + (s.price || 0), 0));
            }
            return;
        }
        setSelectedSeats(toggle);
    }, [maxSeats, getSeatSide, readOnly, disabled, ownKeys, releasedKeys, selectedSeats, controlledSeats, onSeatsSelected]);

    // Calculate total price
    const totalPrice = useMemo(() => {
        return selectedSeats.reduce((sum, seat) => sum + (seat.price || 0), 0);
    }, [selectedSeats]);

    // Notify parent
    useEffect(() => {
        if (isControlled) return;
        onSeatsSelected?.(selectedSeats, totalPrice);
    }, [isControlled, selectedSeats, totalPrice, onSeatsSelected]);

    // Auto-scale logic - Ref-based measurement matching TheaterDesigner approach
    const canvasRef = React.useRef<HTMLDivElement>(null);
    const hasInitialScale = React.useRef(false);

    useEffect(() => {
        if (!theaterData) return;

        const calculateScale = () => {
            if (!canvasRef.current) return;
            const container = containerRef.current;
            if (!container) return;

            window.requestAnimationFrame(() => {
                if (!canvasRef.current || !container) return;

                // Temporarily reset scale AND make canvas absolute so it doesn't inflate parent width
                const originalTransform = canvasRef.current.style.transform;
                const originalPosition = canvasRef.current.style.position;
                const originalWidth = canvasRef.current.style.width;
                canvasRef.current.style.transform = 'scale(1)';
                canvasRef.current.style.position = 'absolute';
                canvasRef.current.style.width = 'max-content';
                const canvasWidth = canvasRef.current.scrollWidth || canvasRef.current.offsetWidth;
                const canvasHeight = canvasRef.current.scrollHeight || canvasRef.current.offsetHeight;
                canvasRef.current.style.transform = originalTransform;
                canvasRef.current.style.position = originalPosition;
                canvasRef.current.style.width = originalWidth;

                if (canvasWidth === 0) return;
                setNaturalSize(previous => previous.width === canvasWidth && previous.height === canvasHeight
                    ? previous
                    : { width: canvasWidth, height: canvasHeight });

                // On mobile, always use viewport width for initial layout, but DON'T fight zoom
                // Use window.innerWidth instead of visualViewport to avoid shrinking when zooming in
                const isMobile = window.innerWidth <= 768;
                const availableWidth = isMobile ? window.innerWidth : Math.min(container.clientWidth, window.innerWidth);

                // Final scale: allow as low as 0.3 for very zoomed-out views,
                // cap at 1.0 — never upscale beyond natural size
                let calculatedScale = availableWidth / canvasWidth;
                calculatedScale = Math.max(0.3, Math.min(1, calculatedScale));

                setScale(calculatedScale);
            });
        };

        // Delay initial calculation to ensure content has rendered
        const timer = setTimeout(calculateScale, hasInitialScale.current ? 0 : 200);
        hasInitialScale.current = true;

        // Use a throttled resize handler
        let resizeTimer: any;
        const handleResize = () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(calculateScale, 150);
        };

        window.addEventListener('resize', handleResize);
        return () => {
            clearTimeout(timer);
            clearTimeout(resizeTimer);
            window.removeEventListener('resize', handleResize);
        };
    // Main floor and balcony can have different dimensions. Recalculate both
    // scale and reserved height whenever the user switches sections.
    }, [theaterData, activeSection]);

    const isZoomed = zoom !== null;
    const displayScale = zoom ?? scale;
    const canZoom = naturalSize.width > 0 && scale < COMFORTABLE_SCALE;

    // Keep the middle of the visible area in place while the zoom level changes.
    const scrollFocus = React.useRef({ x: 0.5, y: 0 });
    const changeZoom = (next: number | null) => {
        const viewport = viewportRef.current;
        if (viewport && isZoomed && viewport.scrollWidth > 0 && viewport.scrollHeight > 0) {
            scrollFocus.current = {
                x: (viewport.scrollLeft + viewport.clientWidth / 2) / viewport.scrollWidth,
                y: (viewport.scrollTop + viewport.clientHeight / 2) / viewport.scrollHeight,
            };
        } else {
            scrollFocus.current = { x: 0.5, y: 0 };
        }
        setZoom(next);
    };
    const zoomIn = () => changeZoom(Math.min(
        MAX_ZOOM_SCALE,
        zoom === null ? FIRST_ZOOM_SCALE : zoom * ZOOM_STEP,
    ));
    const zoomOut = () => {
        if (zoom === null) return;
        const next = zoom / ZOOM_STEP;
        changeZoom(next <= Math.max(scale, COMFORTABLE_SCALE) ? null : next);
    };

    React.useLayoutEffect(() => {
        const viewport = viewportRef.current;
        if (!viewport || zoom === null) return;
        viewport.scrollLeft = scrollFocus.current.x * viewport.scrollWidth - viewport.clientWidth / 2;
        viewport.scrollTop = scrollFocus.current.y * viewport.scrollHeight - viewport.clientHeight / 2;
    }, [zoom]);

    // Render single seat
    const renderSeatSlot = (section: string, rowLabel: string, seatNum: number) => {
        const seatKey = `${section}-${rowLabel}-${seatNum}`;
        const seat = seatMap.get(seatKey);

        const vCount = getVCorridorCount(section, seatNum);
        const vCorridorSpaces = Array.from({ length: vCount }).map((_, i) => (
            <div key={`vcor-${seatKey}-${i}`} className="v-corridor-space" />
        ));

        if (!seat) {
            const isDisabled = theaterData?.layout.disabledSeats?.includes(seatKey);
            return (
                <React.Fragment key={seatKey}>
                    <div className={`seat-slot ${isDisabled ? 'disabled' : 'empty'}`}>
                        {isDisabled && <FiX />}
                    </div>
                    {vCorridorSpaces}
                </React.Fragment>
            );
        }

        const isSelected = selectedSeats.some(
            s => s.row === seat.row &&
                s.seatNumber === seat.seatNumber &&
                s.section === seat.section
        );

        const isHighlighted = highlightedSeats.some(
            s => s.row === seat.row &&
                s.seatNumber === seat.seatNumber &&
                s.section === seat.section
        );
        const isMine = isSelected || ownKeys.has(slotKey(seat)) || releasedKeys.has(slotKey(seat));
        const typeColors = SEAT_TYPE_COLORS[seat.seatType] || SEAT_TYPE_COLORS.standard;
        // isPending takes priority over isBooked (backend marks pending seats as booked too)
        const isPending = seat.isPending && !isHighlighted && !isMine;
        const isConfirmedBooked = seat.isBooked && !seat.isPending && !isHighlighted && !isMine;

        // Force inline styles for booked/pending seats to ensure visibility
        const bookedStyles = isConfirmedBooked ? {
            background: '#1a1a1a',
            borderColor: '#ef4444',
            opacity: 0.7,
            cursor: 'not-allowed',
            pointerEvents: 'none' as const,
        } : isPending ? {
            background: '#78650d',
            borderColor: '#fbbf24',
            opacity: 0.9,
            cursor: 'not-allowed',
            pointerEvents: 'none' as const,
        } : {};

        const isSeatDisabled = isConfirmedBooked || isPending || (!seat.isActive && !isSelected) || readOnly || isHighlighted || disabled;
        const seatTitle = isHighlighted
            ? (isRTL ? `مقعدك في هذا العرض ${seat.row} ${seat.seatNumber}` : `Your seat in this event ${seat.row} ${seat.seatNumber}`)
            : undefined;

        return (
            <React.Fragment key={seatKey}>
                <button
                    className={`seat-btn ${seat.seatType} ${isSelected ? 'selected' : ''} ${isHighlighted ? 'highlighted' : ''} ${isConfirmedBooked ? 'booked' : ''} ${isPending ? 'pending' : ''} ${!seat.isActive ? 'disabled' : ''}`}
                    aria-label={seatTitle}
                    title={seatTitle}
                    style={{
                        '--seat-bg': typeColors.bg,
                        '--seat-border': typeColors.border,
                        ...bookedStyles
                    } as any}
                    onClick={() => handleSeatClick(seat)}
                    disabled={isSeatDisabled}
                >
                    {(isSelected || isHighlighted) ? (
                        <FiCheck className="check-icon" />
                    ) : isConfirmedBooked ? (
                        <FiX style={{ color: '#ef4444', fontSize: '1rem' }} />
                    ) : isPending ? (
                        seat.isPaymentSubmitted
                            ? <FiCheck aria-label="Receipt uploaded" style={{ color: '#fbbf24', fontSize: '0.85rem' }} />
                            : <FiLoader aria-label="Awaiting payment" style={{ color: '#fbbf24', fontSize: '0.85rem' }} />
                    ) : (
                        <span className="seat-num">{seat.seatNumber}</span>
                    )}
                </button>
                {vCorridorSpaces}
            </React.Fragment>
        );
    };

    const renderHCorridorGap = (section: string, rowIndex: number) => {
        const count = getHCorridorCount(section, rowIndex);
        return Array.from({ length: count }).map((_, i) => (
            <div key={`hgor-${section}-${rowIndex}-${i}`} className="h-corridor-space">
                <span className="corridor-label">CORRIDOR</span>
            </div>
        ));
    };


    const renderRow = (section: 'main' | 'balcony', rowLabel: string, rowIndex: number) => {
        const floor = section === 'balcony' ? theaterData?.layout.balcony : theaterData?.layout.mainFloor;
        const seatsPerRow = floor?.seatsPerRow || 0;
        const slots = [];

        // Pre-row corridor
        const preVCount = getVCorridorCount(section, 0);
        const preVSpaces = Array.from({ length: preVCount }).map((_, i) => (
            <div key={`vcor-${section}-${rowLabel}-pre-${i}`} className="v-corridor-space" />
        ));
        slots.push(<React.Fragment key="pre">{preVSpaces}</React.Fragment>);

        for (let s = 1; s <= seatsPerRow; s++) {
            slots.push(renderSeatSlot(section, rowLabel, s));
        }

        const isStageTop = theaterData?.layout?.stage?.position === 'top';
        const leftSideLabel = isStageTop ? `${rowLabel} Left` : `${rowLabel} Right`;
        const rightSideLabel = isStageTop ? `${rowLabel} Right` : `${rowLabel} Left`;

        return (
            <React.Fragment key={`${section}-${rowLabel}`}>
                <div className="seat-row">
                    <div className="row-label">{leftSideLabel}</div>
                    <div className="seats-container">
                        {slots}
                    </div>
                    <div className="row-label">{rightSideLabel}</div>
                </div>
                {renderHCorridorGap(section, rowIndex)}
            </React.Fragment>
        );
    };

    const renderSection = (sectionName: 'main' | 'balcony') => {
        if (!theaterData) return null;
        const rows = getOrderedRowLabels(sectionName);
        if (rows.length === 0) return null;

        return (
            <div key={sectionName} className={`section ${sectionName}-section`}>
                <div className="seats-grid">
                    {renderHCorridorGap(sectionName, -1)}
                    {rows.map((row, idx) => renderRow(sectionName, row, idx))}
                </div>
            </div>
        );
    };

    if (loading) return <div className="seat-selector loading"><FiLoader className="spinner" /><p>Loading seat map...</p></div>;
    if (error) return <div className="seat-selector error"><FiAlertCircle /><p>{error}</p><button onClick={() => window.location.reload()}>Retry</button></div>;

    return (
        <div className="seat-selector" dir="ltr">
            {/* Section Switcher - only show if theater has balcony */}
            {theaterData?.layout.hasBalcony && (
                <div className="section-switcher">
                    <button
                        className={`section-btn ${activeSection === 'main' ? 'active' : ''}`}
                        onClick={() => setActiveSection('main')}
                    >
                        🎭 Main Floor
                    </button>
                    <button
                        className={`section-btn ${activeSection === 'balcony' ? 'active' : ''}`}
                        onClick={() => setActiveSection('balcony')}
                    >
                        🏛️ Balcony
                    </button>
                </div>
            )}

            {/* Legend - between buttons and theater */}
            <div className="seat-legend">
                {Object.entries(SEAT_TYPE_COLORS).map(([type, colors]) => {
                    const pricing = seatPricing.find(p => p.seatType === type);
                    return (
                        <div key={type} className="legend-item">
                            <div className="legend-color" style={{ background: colors.bg }} />
                            <span>{colors.label}</span>
                            {pricing && <span className="legend-price">{pricing.price} EGP</span>}
                        </div>
                    );
                })}
                <div className="legend-item">
                    <div className="legend-color booked" style={{ background: '#1a1a1a', borderColor: '#ef4444', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <span style={{ color: '#ef4444', fontSize: '10px', fontWeight: 'bold' }}>X</span>
                    </div>
                    <span>Booked</span>
                </div>
                <div className="legend-item">
                    <div className="legend-color" style={{ background: '#78650d', borderColor: '#fbbf24', border: '2px solid #fbbf24', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <FiLoader style={{ color: '#fbbf24', fontSize: '9px' }} />
                    </div>
                    <span>Awaiting payment</span>
                </div>
                <div className="legend-item">
                    <div className="legend-color" style={{ background: '#78650d', borderColor: '#fbbf24', border: '2px solid #fbbf24', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <FiCheck style={{ color: '#fbbf24', fontSize: '9px' }} />
                    </div>
                    <span>Receipt sent</span>
                </div>
                {highlightedSeats.length > 0 && (
                    <div className="legend-item">
                        <div className="legend-color highlighted" />
                        <span>{isRTL ? 'مقاعدك في هذا العرض' : 'Your seats in this event'}</span>
                    </div>
                )}
                {!readOnly && (
                    <div className="legend-item">
                        <div className="legend-color selected-legend" />
                        <span>Selected</span>
                    </div>
                )}
            </div>

            {canZoom && (
                <div className="seat-zoom-controls" role="group" aria-label={isRTL ? 'تكبير خريطة المقاعد' : 'Seat map zoom'}>
                    <button type="button" onClick={zoomOut} disabled={!isZoomed} aria-label={isRTL ? 'تصغير' : 'Zoom out'}>
                        <FiMinus />
                    </button>
                    <button type="button" onClick={zoomIn} disabled={zoom !== null && zoom >= MAX_ZOOM_SCALE} aria-label={isRTL ? 'تكبير' : 'Zoom in'}>
                        <FiPlus />
                    </button>
                    <button type="button" className="seat-zoom-fit" onClick={() => changeZoom(null)} disabled={!isZoomed}>
                        {isRTL ? 'المسرح كله' : 'Whole hall'}
                    </button>
                </div>
            )}

            <div className="theater-frame">
                <div
                    className="theater-canvas-container"
                    ref={containerRef}
                    style={naturalSize.height > 0
                        // Reserve the scaled height so nothing is clipped; a zoomed map sizes itself.
                        ? { height: isZoomed ? 'auto' : Math.ceil(naturalSize.height * scale) + 40, minHeight: isZoomed ? 0 : undefined }
                        : undefined}
                >
                  <div className={`seat-map-viewport${isZoomed ? ' is-zoomed' : ''}`} ref={viewportRef}>
                   <div
                    className="seat-map-sizer"
                    style={isZoomed ? {
                        position: 'relative',
                        width: Math.ceil(naturalSize.width * displayScale),
                        height: Math.ceil(naturalSize.height * displayScale),
                        margin: '0 auto',
                    } : undefined}
                   >
                    <div className="theater-canvas" ref={canvasRef} style={{
                        transform: `scale(${displayScale})`,
                        transformOrigin: isZoomed || scale < 1 ? 'top left' : 'top center',
                        ...(isZoomed ? { position: 'absolute', top: 0, left: 0, width: naturalSize.width } : {}),
                    }}>
                        <div className="theater-map-content">
                            {/* Stage at top */}
                            {(theaterData?.layout.stage?.position || 'top') === 'top' && (
                                <motion.div
                                    className="stage stage-top"
                                    style={{ width: `${theaterData?.layout.stage?.width || 60}%` }}
                                    initial={{ opacity: 0, y: -20 }}
                                    animate={{ opacity: 1, y: 0 }}
                                >
                                    <FiChevronsUp className="stage-icon" />
                                    <span>STAGE</span>
                                </motion.div>
                            )}

                            {/* Render only the active section */}
                            {activeSection === 'main' && renderSection('main')}
                            {activeSection === 'balcony' && theaterData?.layout.hasBalcony && renderSection('balcony')}

                            {/* Stage at bottom */}
                            {theaterData?.layout.stage?.position === 'bottom' && (
                                <motion.div
                                    className="stage stage-bottom"
                                    style={{ width: `${theaterData?.layout.stage?.width || 60}%` }}
                                    initial={{ opacity: 0, y: 20 }}
                                    animate={{ opacity: 1, y: 0 }}
                                >
                                    <span>STAGE</span>
                                    <FiChevronsDown className="stage-icon" />
                                </motion.div>
                            )}

                            {/* Labels Overlay */}
                            <div className="labels-overlay">
                                {theaterData?.layout.labels?.filter((label: any) => (label.section || 'main') === activeSection).map((label: any) => {
                                    const isEntry = label.text?.toUpperCase().includes('ENTRY');
                                    const isExit = label.text?.toUpperCase().includes('EXIT');

                                    const style: React.CSSProperties = {
                                        width: label.width || 'auto',
                                        height: label.height || 'auto'
                                    };

                                    if (label.isPixelBased) {
                                        // Pixel-based: x is offset from center, y is from top
                                        style.left = `calc(50% + ${label.position?.x || 0}px)`;
                                        style.top = `${label.position?.y || 0}px`;
                                    } else {
                                        // Legacy percentage-based positioning
                                        style.left = `${label.position?.x || 0}%`;
                                        style.top = `${label.position?.y || 0}%`;
                                    }

                                    return (
                                        <motion.div
                                            key={label.id}
                                            className={`theater-label ${isEntry ? 'label-entry' : ''} ${isExit ? 'label-exit' : ''}`}
                                            style={{
                                                ...style,
                                                minWidth: label.width ? undefined : 'auto'
                                            }}
                                            initial={{ scale: 0 }}
                                            animate={{ scale: 1 }}
                                        >
                                            {label.icon && <span className="label-icon">{label.icon}</span>}
                                            <span className="label-text">{label.text}</span>
                                        </motion.div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                   </div>
                  </div>
                </div>
            </div>
        </div>
    );
};

export default SeatSelector;

