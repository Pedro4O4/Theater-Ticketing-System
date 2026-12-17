"use client";
import React, { useState, useEffect, useMemo } from 'react';
import { FiCheck, FiX, FiDollarSign } from 'react-icons/fi';
import { TheaterLayout } from '@/types/theater';
import TheaterDesigner from '../Theater/TheaterDesigner';
import { createSeatKey, parseSeatKey } from '@/utils/seatKey';
import './EventSeatConfigurator.css';

const SEAT_TYPES = {
    STANDARD: 'standard',
    VIP: 'vip',
    PREMIUM: 'premium',
    WHEELCHAIR: 'wheelchair',
    BOOKED: 'booked'
};

const PRICED_TYPES = ['standard', 'vip', 'premium', 'wheelchair'];

interface SeatConfig {
    section: string;
    row: string;
    seatNumber: number;
    seatType: string;
}

interface PreBookedSeat {
    section: string;
    row: string;
    seatNumber: number;
}

interface EventSeatConfiguratorProps {
    theaterLayout: TheaterLayout;
    initialSeatConfig?: SeatConfig[];
    initialPricing?: Record<string, number>;
    initialPreBookedSeats?: PreBookedSeat[];
    /** Seats held or booked by users: shown as unavailable and left untouched. */
    takenSeats?: PreBookedSeat[];
    /** False while the event's current reservations are unknown. */
    canReserve?: boolean;
    onSave: (config: SeatConfig[], pricing: { seatType: string; price: number }[], preBookedSeats: PreBookedSeat[]) => void;
    onCancel: () => void;
}

const NO_CONFIG: SeatConfig[] = [];
const NO_SEATS: PreBookedSeat[] = [];
const NO_PRICING: Record<string, number> = {};

const EventSeatConfigurator: React.FC<EventSeatConfiguratorProps> = ({
    theaterLayout, initialSeatConfig = NO_CONFIG, initialPricing = NO_PRICING, initialPreBookedSeats = NO_SEATS,
    takenSeats = NO_SEATS, canReserve = true, onSave, onCancel
}) => {
    const [currentCategory, setCurrentCategory] = useState(SEAT_TYPES.VIP);
    // Seat types and organizer reservations are kept apart, so un-reserving a seat keeps its type.
    const [paint, setPaint] = useState<{ categories: Record<string, string>; reserved: Set<string> }>(
        { categories: {}, reserved: new Set() },
    );
    const { categories: categoryMap, reserved: reservedKeys } = paint;
    const takenKeys = useMemo(
        () => new Set(takenSeats.map(s => createSeatKey(s.section || 'main', s.row, s.seatNumber))),
        [takenSeats],
    );
    const seatMap = useMemo(() => {
        const map = { ...categoryMap };
        reservedKeys.forEach(key => { map[key] = SEAT_TYPES.BOOKED; });
        return map;
    }, [categoryMap, reservedKeys]);
    const [pricing, setPricing] = useState<Record<string, number>>({
        standard: initialPricing.standard || 0,
        vip: initialPricing.vip || 0,
        premium: initialPricing.premium || 0,
        wheelchair: initialPricing.wheelchair || 0
    });

    useEffect(() => {
        const initialMap: Record<string, string> = {};
        if (theaterLayout?.seatCategories) {
            Object.entries(theaterLayout.seatCategories).forEach(([key, type]) => {
                initialMap[key] = type;
            });
        }
        if (initialSeatConfig && initialSeatConfig.length > 0) {
            initialSeatConfig.forEach(cfg => {
                const key = createSeatKey(cfg.section || 'main', cfg.row, cfg.seatNumber);
                initialMap[key] = cfg.seatType;
            });
        }
        setPaint({
            categories: initialMap,
            reserved: new Set(
                initialPreBookedSeats.map(s => createSeatKey(s.section || 'main', s.row, s.seatNumber)),
            ),
        });
    }, [theaterLayout, initialSeatConfig, initialPreBookedSeats]);

    const isSeatRemoved = (section: string, row: string, seatNum: number) => {
        const key = createSeatKey(section, row, seatNum);
        return theaterLayout?.removedSeats?.includes(key) || false;
    };

    const isSeatDisabled = (section: string, row: string, seatNum: number) => {
        const key = createSeatKey(section, row, seatNum);
        return theaterLayout?.disabledSeats?.includes(key) || false;
    };

    const isSeatPaintable = (section: string, row: string, seatNum: number) =>
        !isSeatRemoved(section, row, seatNum)
        && !isSeatDisabled(section, row, seatNum)
        && !takenKeys.has(createSeatKey(section, row, seatNum));

    const paintSeats = (keys: string[]) => {
        if (keys.length === 0) return;
        if (currentCategory === SEAT_TYPES.BOOKED) {
            if (!canReserve) return;
            const unreserve = keys.every(key => reservedKeys.has(key));
            setPaint(prev => {
                const reserved = new Set(prev.reserved);
                keys.forEach(key => { if (unreserve) reserved.delete(key); else reserved.add(key); });
                return { ...prev, reserved };
            });
            return;
        }

        const clear = keys.every(key => seatMap[key] === currentCategory);
        setPaint(prev => {
            const categories = { ...prev.categories };
            const reserved = new Set(prev.reserved);
            keys.forEach(key => {
                reserved.delete(key);
                if (clear) delete categories[key];
                else categories[key] = currentCategory;
            });
            return { categories, reserved };
        });
    };

    const handleSeatClick = (section: string, rowLabel: string, seatNum: number) => {
        if (!isSeatPaintable(section, rowLabel, seatNum)) return;
        paintSeats([createSeatKey(section, rowLabel, seatNum)]);
    };

    const handleRowClick = (section: string, rowLabel: string, seatsPerRow: number) => {
        const keys: string[] = [];
        for (let i = 1; i <= seatsPerRow; i++) {
            if (isSeatPaintable(section, rowLabel, i)) keys.push(createSeatKey(section, rowLabel, i));
        }
        paintSeats(keys);
    };

    const handlePriceChange = (category: string, value: string) => {
        setPricing(prev => ({ ...prev, [category]: parseFloat(value) || 0 }));
    };

    const handleSave = () => {
        const configArray: SeatConfig[] = [];
        const preBookedArray: PreBookedSeat[] = [];

        Object.entries(categoryMap).forEach(([key, type]) => {
            const seat = parseSeatKey(key);
            if (!seat || type === SEAT_TYPES.BOOKED) return;
            configArray.push({ ...seat, seatType: type });
        });
        reservedKeys.forEach(key => {
            const seat = parseSeatKey(key);
            if (seat && !takenKeys.has(key)) preBookedArray.push(seat);
        });

        const pricingArray = Object.entries(pricing).map(([type, price]) => ({ seatType: type, price }));
        onSave(configArray, pricingArray, preBookedArray);
    };

    // Convert theaterLayout to the format expected by TheaterDesigner
    const designerLayout = {
        stage: {
            position: (theaterLayout?.stage?.position || 'top') as 'top' | 'bottom',
            width: theaterLayout?.stage?.width ?? 80,
            height: theaterLayout?.stage?.height ?? 60
        },
        mainFloor: {
            rows: theaterLayout?.mainFloor?.rows || 10,
            seatsPerRow: theaterLayout?.mainFloor?.seatsPerRow || 12,
            aislePositions: theaterLayout?.mainFloor?.aislePositions || [],
            rowLabels: theaterLayout?.mainFloor?.rowLabels || []
        },
        hasBalcony: theaterLayout?.hasBalcony || false,
        balcony: {
            rows: theaterLayout?.balcony?.rows || 0,
            seatsPerRow: theaterLayout?.balcony?.seatsPerRow || 0,
            aislePositions: theaterLayout?.balcony?.aislePositions || [],
            rowLabels: theaterLayout?.balcony?.rowLabels || []
        },
        removedSeats: theaterLayout?.removedSeats || [],
        disabledSeats: theaterLayout?.disabledSeats || [],
        hCorridors: theaterLayout?.hCorridors || {},
        vCorridors: theaterLayout?.vCorridors || {},
        seatCategories: theaterLayout?.seatCategories || {},
        labels: theaterLayout?.labels || []
    };

    return (
        <div className="event-seat-configurator fullpage">
            <div className="configurator-header">
                <div className="header-left">
                    <h3>Configure Event Seating & Pricing</h3>
                    <p>Select categories, set prices, and click seats to customize.</p>
                </div>
                <div className="header-actions">
                    <button className="secondary-btn" onClick={onCancel}>
                        <FiX /> Cancel
                    </button>
                    <button className="primary-btn" onClick={handleSave}>
                        <FiCheck /> Save Configuration
                    </button>
                </div>
            </div>
            <div className="configurator-main">
                <div className="configurator-sidebar">
                    <div className="sidebar-section">
                        <h4>Paint Category</h4>
                        <p className="section-hint">Select a category, then click seats to apply</p>
                        <div className="category-list">
                            {Object.values(SEAT_TYPES).filter(type => canReserve || type !== SEAT_TYPES.BOOKED).map(type => (
                                <button
                                    key={type}
                                    className={`category-select-btn type-${type} ${currentCategory === type ? 'active' : ''}`}
                                    onClick={() => setCurrentCategory(type)}
                                >
                                    <span className="cat-color"></span>
                                    <span className="cat-name">{type.charAt(0).toUpperCase() + type.slice(1)}</span>
                                    {currentCategory === type && <FiCheck className="cat-check" />}
                                </button>
                            ))}
                        </div>
                        {!canReserve && (
                            <p className="section-hint" role="alert">
                                The current reserved seats could not be loaded, so reservations cannot be changed right now.
                            </p>
                        )}
                    </div>
                    <div className="sidebar-section pricing-section">
                        <h4><FiDollarSign /> Set Prices</h4>
                        <p className="section-hint">Define price for each seat type</p>
                        <div className="pricing-inputs">
                            {PRICED_TYPES.map(type => (
                                <div key={type} className={`price-input-row type-${type}`}>
                                    <span className="price-cat-color"></span>
                                    <label>{type.charAt(0).toUpperCase() + type.slice(1)}</label>
                                    <div className="price-input-wrapper">
                                        <span className="currency">EGP</span>
                                        <input
                                            type="text"
                                            inputMode="decimal"
                                            value={pricing[type] || ''}
                                            onChange={(e) => handlePriceChange(type, e.target.value)}
                                            placeholder="0.00"
                                        />
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                    <div className="sidebar-section legend-section">
                        <h4>Legend</h4>
                        <div className="legend-list">
                            <div className="legend-item"><div className="legend-color standard" /><span>Standard</span></div>
                            <div className="legend-item"><div className="legend-color vip" /><span>VIP</span></div>
                            <div className="legend-item"><div className="legend-color premium" /><span>Premium</span></div>
                            <div className="legend-item"><div className="legend-color wheelchair" /><span>Wheelchair</span></div>
                            <div className="legend-item"><div className="legend-color booked" /><span>Booked (Reserved)</span></div>
                            {takenKeys.size > 0 && (
                                <div className="legend-item"><div className="legend-color taken" style={{ background: '#1a1a1a', border: '2px solid #ef4444' }} /><span>Held or booked by buyers</span></div>
                            )}
                            <div className="legend-item"><div className="legend-color disabled" /><span>Removed</span></div>
                        </div>
                    </div>
                </div>
                <div className="configurator-canvas-area">
                    <TheaterDesigner
                        initialLayout={designerLayout as any}
                        isPreviewMode={true}
                        isCategoryMode={true}
                        seatCategoryMap={seatMap}
                        unavailableSeatKeys={takenKeys}
                        currentCategory={currentCategory}
                        onSeatClick={handleSeatClick}
                        onRowClick={handleRowClick}
                        showLabelAccents={true}
                        allowLabelDragging={true}
                    />
                </div>
            </div>
        </div>
    );
};

export default EventSeatConfigurator;
