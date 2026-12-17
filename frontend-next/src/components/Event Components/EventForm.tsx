"use client";
import React, { useState, useEffect, useRef } from 'react';
import api from '@/services/api';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/auth/AuthContext';
import { motion, AnimatePresence } from 'framer-motion';
import './EventForm.css';
import { getImageUrl } from '@/utils/imageHelper';
import EventSeatConfigurator from './EventSeatConfigurator';
import { FiLayout } from 'react-icons/fi';
import { Theater } from '@/types/theater';
import { Event } from '@/types/event';
import { toast } from 'react-toastify';
import { createSeatKey } from '@/utils/seatKey';
import ConfirmationDialog from '@/components/AdminComponent/ConfirmationDialog';
import {
    getChangedReapprovalFields, REAPPROVAL_FIELD_LABELS,
    type ReapprovalField, type ReapprovalValues,
} from './eventReapproval';

const PRICED_SEAT_TYPES = ['standard', 'vip', 'premium', 'wheelchair'];

interface SeatRef {
    section: string;
    row: string;
    seatNumber: number;
}

// 'not-needed': a new event, or one that had no seat map when the form opened.
type ReservationsStatus = 'not-needed' | 'loading' | 'loaded' | 'failed';

const toSeatRefs = (value: SeatRef[]): SeatRef[] =>
    value.map(s => ({
        section: s.section || 'main',
        row: s.row,
        seatNumber: s.seatNumber,
    }));

interface ReservedSeatsResponse {
    success?: boolean;
    data?: { reserved?: SeatRef[]; taken?: SeatRef[] };
}

const seatRefKey = (seat: SeatRef) => createSeatKey(seat.section, seat.row, seat.seatNumber);

const getErrorMessage = (err: unknown): string => {
    const error = err as { message?: string; response?: { data?: { message?: string | string[] } } };
    const message = error.response?.data?.message;
    return (Array.isArray(message) ? message.join(', ') : message) || error.message || 'Unexpected error';
};

const getStoredTheaterId = (initialData: Partial<Event> | undefined): string => {
    const theater = (initialData as { theater?: string | { _id?: string } } | undefined)?.theater;
    return String((typeof theater === 'object' ? theater?._id : theater) || '');
};

interface EventFormProps {
    initialData?: Partial<Event>;
    isEdit?: boolean;
    eventId?: string;
}

const EventForm: React.FC<EventFormProps> = ({ initialData, isEdit, eventId }) => {
    const router = useRouter();
    const { user } = useAuth();

    const [formData, setFormData] = useState({
        title: initialData?.title || '',
        description: initialData?.description || '',
        date: initialData?.date ? new Date(initialData.date).toISOString().split('T')[0] : '',
        location: initialData?.location || '',
        category: initialData?.category || 'theater',
        startTime: initialData?.startTime || '',
        endTime: initialData?.endTime || '',
        cancellationDeadline: initialData?.cancellationDeadline ? new Date(initialData.cancellationDeadline).toISOString().split('T')[0] : '',
        ticketPrice: initialData?.ticketPrice || 0,
        totalTickets: initialData?.totalTickets || 0,
        imageFile: null as File | null,
        imagePreview: null as string | null,
        image: initialData?.image || '',
        useImageUrl: false,
        imageUrl: '',
        hasTheaterSeating: initialData?.hasTheaterSeating || false,
        requiresOrganizerApproval: initialData?.requiresOrganizerApproval ?? true,
        paymentDeadlineMinutes: initialData?.paymentDeadlineMinutes || 30,
        seatHoldDeadlineMinutes: initialData?.seatHoldDeadlineMinutes || 3,
        theaterId: getStoredTheaterId(initialData),
        seatPricing: {} as Record<string, number>
    });

    const [theaters, setTheaters] = useState<Theater[]>([]);
    const [selectedTheaterLayout, setSelectedTheaterLayout] = useState<any>(null);
    const [showSeatConfigurator, setShowSeatConfigurator] = useState(false);
    const [eventSeatConfig, setEventSeatConfig] = useState<any[]>(initialData?.seatConfig || []);
    const [preBookedSeats, setPreBookedSeats] = useState<SeatRef[]>([]);
    const [takenSeats, setTakenSeats] = useState<SeatRef[]>([]);
    const storedReservedSeats = useRef<SeatRef[]>([]);

    const originalTheaterId = getStoredTheaterId(initialData);
    const [reservationsStatus, setReservationsStatus] = useState<ReservationsStatus>(
        isEdit && eventId && initialData?.hasTheaterSeating && originalTheaterId ? 'loading' : 'not-needed',
    );
    const theaterChanged = formData.theaterId !== originalTheaterId;
    const [reapprovalFields, setReapprovalFields] = useState<ReapprovalField[] | null>(null);

    useEffect(() => {
        if (reservationsStatus !== 'loading' || !eventId) return;
        let cancelled = false;
        const loadReservations = async () => {
            try {
                const response = await api.get<ReservedSeatsResponse>(`/event/${eventId}/reserved-seats`);
                if (cancelled) return;
                const data = response.data?.data;
                if (!response.data?.success || !Array.isArray(data?.reserved) || !Array.isArray(data?.taken)) {
                    throw new Error('Unexpected reserved seats response');
                }
                storedReservedSeats.current = toSeatRefs(data.reserved!);
                setPreBookedSeats(storedReservedSeats.current);
                setTakenSeats(toSeatRefs(data.taken!));
                setReservationsStatus('loaded');
            } catch (err) {
                if (cancelled) return;
                console.error('Error fetching reserved seats:', err);
                setReservationsStatus('failed');
            }
        };
        loadReservations();
        return () => { cancelled = true; };
    }, [eventId, reservationsStatus]);

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [showFullImage, setShowFullImage] = useState(false);
    const imageObjectUrlRef = useRef<string | null>(null);

    useEffect(() => {
        const fetchTheaters = async () => {
            try {
                const response = await api.get<any>('/theater?active=true');
                if (response.data.success) {
                    setTheaters(response.data.data);
                }
            } catch (err) {
                console.error("Error fetching theaters:", err);
            }
        };
        fetchTheaters();

        if (initialData?.seatPricing) {
            const pricing: Record<string, number> = {};
            initialData.seatPricing.forEach((sp: any) => {
                pricing[sp.seatType] = sp.price;
            });
            setFormData(prev => ({ ...prev, seatPricing: pricing }));
        }

        if (formData.theaterId) {
            handleTheaterChange(formData.theaterId, false);
        }

        return () => {
            if (imageObjectUrlRef.current) {
                URL.revokeObjectURL(imageObjectUrlRef.current);
            }
        };
    }, []);

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
        const { name, value, type } = e.target;
        const checked = (e.target as HTMLInputElement).checked;

        if (name === 'theaterId' && isEdit && originalTheaterId && value !== originalTheaterId) {
            if (reservationsStatus === 'loading') {
                toast.error('Please wait until the current seats have loaded before changing the theater.');
                return;
            }
            if (takenSeats.length > 0) {
                const message = `This event has ${takenSeats.length} seat(s) held or booked by buyers, so its theater cannot be changed.`;
                setError(message);
                toast.error(message);
                return;
            }
        }

        setFormData(prev => ({
            ...prev,
            [name]: type === 'checkbox'
                ? checked
                : (name === 'totalTickets' || name === 'ticketPrice' || name === 'paymentDeadlineMinutes' || name === 'seatHoldDeadlineMinutes' ? parseFloat(value) || 0 : value)
        }));

        if (name === 'theaterId') {
            if (value) {
                handleTheaterChange(value, true);
            } else {
                setSelectedTheaterLayout(null);
                setEventSeatConfig([]);
                setPreBookedSeats([]);
            }
        }
    };

    const handleTheaterChange = async (theaterId: string, resetSeatConfiguration: boolean) => {
        try {
            if (resetSeatConfiguration) {
                // Seat keys are scoped to a theater. Never carry a previous theater's
                // custom configuration or reserved seats into a newly selected theater.
                // Going back to the event's own theater restores what is stored for it.
                const isOriginal = Boolean(isEdit) && theaterId === originalTheaterId;
                setEventSeatConfig(isOriginal ? (initialData?.seatConfig || []) : []);
                setPreBookedSeats(isOriginal ? storedReservedSeats.current : []);
            }
            const response = await api.get<any>(`/theater/${theaterId}`);
            if (response.data.success) {
                const theater = response.data.data;
                setSelectedTheaterLayout(theater.layout);
                updatePricingCategories(theater.layout, []);
                if (!isEdit && theater.totalSeats) {
                    setFormData(prev => ({ ...prev, totalTickets: theater.totalSeats }));
                }
            }
        } catch (err) {
            console.error("Error fetching theater layout:", err);
        }
    };

    const updatePricingCategories = (layout: any, currentOverrides: any[]) => {
        const categories = new Set(['standard']);
        if (layout.seatCategories) {
            Object.values(layout.seatCategories).forEach((cat: any) => {
                if (PRICED_SEAT_TYPES.includes(cat)) {
                    categories.add(cat);
                }
            });
        }
        if (currentOverrides) {
            currentOverrides.forEach(cfg => {
                if (PRICED_SEAT_TYPES.includes(cfg.seatType)) {
                    categories.add(cfg.seatType);
                }
            });
        }

        setFormData(prev => {
            const newPricing = { ...prev.seatPricing };
            categories.forEach(cat => {
                if (newPricing[cat] === undefined) {
                    newPricing[cat] = prev.ticketPrice || 0;
                }
            });
            return { ...prev, seatPricing: newPricing };
        });
    };

    const handleSeatConfigSave = (newConfig: any[], newPricing: any[], newPreBooked: any[] = []) => {
        setEventSeatConfig(newConfig);
        setPreBookedSeats(newPreBooked);
        const pricingObj: Record<string, number> = {};
        newPricing.forEach(p => { pricingObj[p.seatType] = p.price; });
        setFormData(prev => ({ ...prev, seatPricing: pricingObj }));
        setShowSeatConfigurator(false);
    };

    const handlePriceChange = (category: string, price: string) => {
        setFormData(prev => ({
            ...prev,
            seatPricing: { ...prev.seatPricing, [category]: parseFloat(price) || 0 }
        }));
    };

    const clearObjectImagePreview = () => {
        if (imageObjectUrlRef.current) {
            URL.revokeObjectURL(imageObjectUrlRef.current);
            imageObjectUrlRef.current = null;
        }
    };

    const handleImageFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        clearObjectImagePreview();
        const imagePreview = URL.createObjectURL(file);
        imageObjectUrlRef.current = imagePreview;
        setFormData(prev => ({ ...prev, imageFile: file, imagePreview }));
    };

    // Helper function to compress image before converting to base64
    const compressImage = (file: File): Promise<string> => {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                const img = new Image();
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    let width = img.width;
                    let height = img.height;

                    // Resize if image is too large (max 1200px width)
                    const maxWidth = 1200;
                    if (width > maxWidth) {
                        height = (height * maxWidth) / width;
                        width = maxWidth;
                    }

                    canvas.width = width;
                    canvas.height = height;
                    const ctx = canvas.getContext('2d');
                    ctx?.drawImage(img, 0, 0, width, height);

                    // Convert to base64 with compression (0.8 quality for JPEG)
                    const compressedBase64 = canvas.toDataURL('image/jpeg', 0.8);
                    resolve(compressedBase64);
                };
                img.onerror = reject;
                img.src = e.target?.result as string;
            };
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });
    };

    const getReapprovalChanges = (): ReapprovalField[] => {
        const storedPricing: Record<string, number> = {};
        initialData?.seatPricing?.forEach(sp => { storedPricing[sp.seatType] = sp.price; });
        const stored: ReapprovalValues = {
            title: initialData?.title || '',
            description: initialData?.description || '',
            date: initialData?.date ? new Date(initialData.date).toISOString().split('T')[0] : '',
            startTime: initialData?.startTime || '',
            location: initialData?.location || '',
            ticketPrice: initialData?.ticketPrice || 0,
            hasTheaterSeating: initialData?.hasTheaterSeating || false,
            theaterId: originalTheaterId,
            seatPricing: storedPricing,
        };
        return getChangedReapprovalFields(stored, formData);
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (formData.hasTheaterSeating && (!formData.theaterId || !selectedTheaterLayout)) {
            const message = 'Choose a valid theater before saving a theater-seating event.';
            setError(message);
            toast.error(message);
            return;
        }
        if (isEdit && formData.hasTheaterSeating && reservationsStatus === 'loading') {
            toast.error('The current seats are still loading. Try again in a moment.');
            return;
        }
        if (isEdit && user?.role !== 'System Admin' && String(initialData?.status || '').toLowerCase() === 'approved') {
            const changes = getReapprovalChanges();
            if (changes.length > 0) {
                setReapprovalFields(changes);
                return;
            }
        }
        await submitEvent();
    };

    const refreshTakenSeats = async () => {
        try {
            const response = await api.get<ReservedSeatsResponse>(`/event/${eventId}/reserved-seats`);
            const data = response.data?.data;
            if (!response.data?.success || !Array.isArray(data?.taken)) return;
            const taken = toSeatRefs(data.taken);
            const takenKeys = new Set(taken.map(seatRefKey));
            setTakenSeats(taken);
            setPreBookedSeats(prev => prev.filter(seat => !takenKeys.has(seatRefKey(seat))));
        } catch (err) {
            console.error('Error refreshing reserved seats:', err);
        }
    };

    const submitEvent = async () => {
        setReapprovalFields(null);
        try {
            setLoading(true);
            setError(null);

            // Convert image file to base64 with compression if needed
            let imageData = formData.image;
            if (formData.useImageUrl && formData.imageUrl) {
                imageData = formData.imageUrl;
            } else if (formData.imageFile) {
                imageData = await compressImage(formData.imageFile);
            }

            const requestData: any = {
                title: formData.title,
                description: formData.description,
                date: formData.date,
                location: formData.location,
                category: formData.category,
                startTime: formData.startTime,
                endTime: formData.endTime,
                cancellationDeadline: formData.cancellationDeadline ? new Date(formData.cancellationDeadline).toISOString() : undefined,
                ticketPrice: formData.hasTheaterSeating ? 0 : formData.ticketPrice,
                totalTickets: formData.totalTickets,
                hasTheaterSeating: formData.hasTheaterSeating,
                requiresOrganizerApproval: formData.requiresOrganizerApproval,
                paymentDeadlineMinutes: formData.paymentDeadlineMinutes,
                seatHoldDeadlineMinutes: formData.seatHoldDeadlineMinutes,
                image: imageData
            };

            if (formData.hasTheaterSeating && formData.theaterId) {
                requestData.theater = formData.theaterId;
                requestData.seatPricing = Object.entries(formData.seatPricing)
                    .filter(([type]) => PRICED_SEAT_TYPES.includes(type))
                    .map(([type, price]) => ({
                        seatType: type,
                        price: price
                    }));
                if (eventSeatConfig && eventSeatConfig.length > 0) {
                    requestData.seatConfig = eventSeatConfig;
                }
                // On edit the list replaces the stored reservations, including with [].
                // It is left out when the stored ones could not be loaded.
                const sendReservations = isEdit
                    ? reservationsStatus === 'loaded' || theaterChanged || preBookedSeats.length > 0
                    : preBookedSeats.length > 0;
                if (sendReservations) {
                    requestData.preBookedSeats = preBookedSeats;
                }
            }

            if (isEdit) {
                // Only send these when they were actually edited, so saving unrelated
                // settings never looks like a change that needs re-approval.
                const changed = new Set<string>(getReapprovalChanges());
                Object.keys(REAPPROVAL_FIELD_LABELS).forEach(field => {
                    if (!changed.has(field)) delete requestData[field];
                });
            }
            
            let response;
            if (isEdit && eventId) {
                response = await api.put(`/event/${eventId}`, requestData);
            } else {
                response = await api.post('/event', requestData);
            }

            if (response.data.success) {
                toast.success(isEdit ? 'Event updated!' : 'Event created!');
                router.push('/my-events');
            }
        } catch (err) {
            const message = getErrorMessage(err);
            setError('Failed to save event. ' + message);
            toast.error(message);
            const status = (err as { response?: { status?: number } }).response?.status;
            if (isEdit && eventId && status === 409 && reservationsStatus === 'loaded') {
                await refreshTakenSeats();
            }
        } finally {
            setLoading(false);
        }
    };

    if (showSeatConfigurator && selectedTheaterLayout) {
        return (
            <EventSeatConfigurator
                theaterLayout={selectedTheaterLayout}
                initialSeatConfig={eventSeatConfig}
                initialPricing={formData.seatPricing}
                initialPreBookedSeats={preBookedSeats}
                takenSeats={theaterChanged ? undefined : takenSeats}
                canReserve={reservationsStatus !== 'failed' || theaterChanged}
                onSave={handleSeatConfigSave}
                onCancel={() => setShowSeatConfigurator(false)}
            />
        );
    }

    return (
        <div className="event-form-container">
            <h2>{isEdit ? 'Edit Event' : 'Create New Event'}</h2>
            {error && <div className="error-message">{error}</div>}

            <form onSubmit={handleSubmit} className="event-form">
                <div className="form-group">
                    <label htmlFor="title">Event Title*</label>
                    <input type="text" id="title" name="title" value={formData.title} onChange={handleChange} required placeholder="Enter event title" />
                </div>

                <div className="form-group">
                    <label htmlFor="description">Description*</label>
                    <textarea id="description" name="description" value={formData.description} onChange={handleChange} required rows={4} placeholder="Enter event description" />
                </div>

                <div className="form-row" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                    <div className="form-group">
                        <label htmlFor="date">Event Date*</label>
                        <input type="date" id="date" name="date" value={formData.date} onChange={handleChange} required />
                    </div>
                    <div className="form-group">
                        <label htmlFor="cancellationDeadline">Ticket Cancellation Request Deadline*</label>
                        <input type="date" id="cancellationDeadline" name="cancellationDeadline" value={formData.cancellationDeadline} onChange={handleChange} required />
                    </div>
                </div>

                <div className="form-row" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                    <div className="form-group">
                        <label htmlFor="startTime">Start Time*</label>
                        <input type="time" id="startTime" name="startTime" value={formData.startTime} onChange={handleChange} required />
                    </div>
                    <div className="form-group">
                        <label htmlFor="endTime">End Time*</label>
                        <input type="time" id="endTime" name="endTime" value={formData.endTime} onChange={handleChange} required />
                    </div>
                </div>

                <div className="form-group">
                    <label htmlFor="location">Location*</label>
                    <input type="text" id="location" name="location" value={formData.location} onChange={handleChange} required placeholder="Enter event location" />
                </div>

                <div className="ticket-fulfillment-group">
                    <div className="fulfillment-header">
                        <label>Ticket Issuing</label>
                        <p className="help-text">Choose whether users wait for payment approval or receive QR tickets immediately.</p>
                    </div>

                    <div className="fulfillment-options">
                        <label className={`fulfillment-option ${formData.requiresOrganizerApproval ? 'active' : ''}`}>
                            <input
                                type="radio"
                                name="requiresOrganizerApproval"
                                checked={formData.requiresOrganizerApproval}
                                onChange={() => setFormData(prev => ({ ...prev, requiresOrganizerApproval: true }))}
                            />
                            <span>
                                <strong>Manual payment approval</strong>
                                <small>User pays by InstaPay, uploads receipt, then organizer confirms tickets.</small>
                            </span>
                        </label>

                        <label className={`fulfillment-option ${!formData.requiresOrganizerApproval ? 'active' : ''}`}>
                            <input
                                type="radio"
                                name="requiresOrganizerApproval"
                                checked={!formData.requiresOrganizerApproval}
                                onChange={() => setFormData(prev => ({ ...prev, requiresOrganizerApproval: false }))}
                            />
                            <span>
                                <strong>Instant QR tickets</strong>
                                <small>User gets QR tickets right after filling attendee information.</small>
                            </span>
                        </label>
                    </div>

                    {formData.requiresOrganizerApproval && (
                        <div className="form-group payment-deadline-field">
                            <label htmlFor="paymentDeadlineMinutes">Payment Time Limit (minutes)*</label>
                            <input
                                type="number"
                                id="paymentDeadlineMinutes"
                                name="paymentDeadlineMinutes"
                                value={formData.paymentDeadlineMinutes}
                                onChange={handleChange}
                                min="1"
                                max="10080"
                                step="1"
                                required
                            />
                            <p className="help-text">Pending bookings without an uploaded receipt expire after this time.</p>
                        </div>
                    )}

                    <div className="form-group payment-deadline-field">
                        <label htmlFor="seatHoldDeadlineMinutes">Seat Hold Time Limit (minutes)*</label>
                        <input
                            type="number"
                            id="seatHoldDeadlineMinutes"
                            name="seatHoldDeadlineMinutes"
                            value={formData.seatHoldDeadlineMinutes}
                            onChange={handleChange}
                            min="1"
                            max="1440"
                            step="1"
                            required
                        />
                        <p className="help-text">Selected seats stay locked for this long while the user fills attendee information.</p>
                    </div>
                </div>

                <div className="form-group checkbox-group">
                    <label>
                        <input type="checkbox" name="hasTheaterSeating" checked={formData.hasTheaterSeating} onChange={handleChange} />
                        Use Theater Seating
                    </label>
                </div>

                {formData.hasTheaterSeating && (
                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="theater-selection-area">
                        <div className="form-group">
                            <label htmlFor="theaterId">Select Theater*</label>
                            <select id="theaterId" name="theaterId" value={formData.theaterId} onChange={handleChange} required={formData.hasTheaterSeating}>
                                <option value="">-- Choose a Theater --</option>
                                {theaters.map(theater => (
                                    <option key={theater._id} value={theater._id}>
                                        {theater.name} ({theater.totalSeats} seats)
                                    </option>
                                ))}
                            </select>
                        </div>

                        {selectedTheaterLayout && (
                            <div className="form-group pricing-group">
                                <div className="pricing-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                                    <div>
                                        <label style={{ marginBottom: 0 }}>Seat Tier Pricing*</label>
                                        <p className="help-text" style={{ fontSize: '0.8rem', color: '#94a3b8', margin: 0 }}>Set prices for each category.</p>
                                    </div>
                                    <button type="button" className="edit-seats-btn" onClick={() => setShowSeatConfigurator(true)} disabled={reservationsStatus === 'loading'}>
                                        <FiLayout /> {reservationsStatus === 'loading' ? 'Loading seats...' : 'Configure Layout'}
                                    </button>
                                </div>
                                {reservationsStatus === 'failed' && !theaterChanged && (
                                    <p className="help-text" role="alert" style={{ color: '#f87171' }}>
                                        Your reserved seats could not be loaded. You can still save other changes; reserved seats will stay as they are.
                                    </p>
                                )}
                                <div className="pricing-grid">
                                    {Object.keys(formData.seatPricing).map(type => (
                                        <div key={type} className={`pricing-item type-${type}`}>
                                            <span className="type-label">{type.toUpperCase()}</span>
                                            <div className="price-input-wrapper">
                                                <span className="currency">EGP</span>
                                                <input
                                                    type="number"
                                                    value={formData.seatPricing[type]}
                                                    onChange={(e) => handlePriceChange(type, e.target.value)}
                                                    placeholder="Price"
                                                    min="0"
                                                    step="0.01"
                                                    required
                                                />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </motion.div>
                )}

                <div className="form-row" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                    <div className="form-group">
                        <label htmlFor="totalTickets">{formData.hasTheaterSeating ? 'Capacity (Auto)' : 'Available Tickets*'}</label>
                        <input type="number" id="totalTickets" name="totalTickets" value={formData.totalTickets} onChange={handleChange} required min="1" disabled={formData.hasTheaterSeating} />
                    </div>
                    {!formData.hasTheaterSeating && (
                        <div className="form-group">
                            <label htmlFor="ticketPrice">Base Ticket Price (EGP)*</label>
                            <input type="number" id="ticketPrice" name="ticketPrice" value={formData.ticketPrice} onChange={handleChange} required={!formData.hasTheaterSeating} step="0.01" min="0" />
                        </div>
                    )}
                </div>

                <div className="form-group image-section">
                    <label>Event Image</label>
                    <div className="image-preview-container">
                        {(formData.imagePreview || formData.image) && (
                            <div className="image-preview" onClick={() => setShowFullImage(true)}>
                                <img src={formData.imagePreview || getImageUrl(formData.image)} alt="Preview" />
                            </div>
                        )}
                    </div>

                    <div className="image-source-buttons">
                        <button type="button" className={`source-select-btn ${!formData.useImageUrl ? 'active' : ''}`} onClick={() => setFormData(prev => ({ ...prev, useImageUrl: false }))}>Upload</button>
                        <button type="button" className={`source-select-btn ${formData.useImageUrl ? 'active' : ''}`} onClick={() => {
                            clearObjectImagePreview();
                            setFormData(prev => ({ ...prev, useImageUrl: true, imageFile: null, imagePreview: null }));
                        }}>URL</button>
                    </div>

                    <div className="image-input-container">
                        {formData.useImageUrl ? (
                            <input type="url" name="imageUrl" value={formData.imageUrl} onChange={(e) => setFormData(prev => ({ ...prev, imageUrl: e.target.value, image: e.target.value }))} placeholder="Enter image URL" className="form-input" />
                        ) : (
                            <input type="file" accept="image/*" onChange={handleImageFileChange} className="form-input" />
                        )}
                    </div>
                </div>

                <div className="form-actions">
                    <button type="button" onClick={() => router.push('/my-events')} className="cancel-button">Cancel</button>
                    <button type="submit" className="submit-button" disabled={loading}>
                        {loading ? 'Processing...' : (isEdit ? 'Update Event' : 'Create Event')}
                    </button>
                </div>
            </form>

            <ConfirmationDialog
                isOpen={reapprovalFields !== null}
                variant="warning"
                title="Send this event for re-approval?"
                message={`This event is already approved. You changed its ${(reapprovalFields || []).map(field => REAPPROVAL_FIELD_LABELS[field]).join(', ')}.`}
                note="After saving, the event is hidden from buyers until an admin approves it again."
                confirmText="Save and send for approval"
                cancelText="Keep editing"
                isLoading={loading}
                onConfirm={submitEvent}
                onCancel={() => setReapprovalFields(null)}
            />

            <AnimatePresence>
                {showFullImage && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="full-image-modal" onClick={() => setShowFullImage(false)}>
                        <div className="modal-content">
                            <img src={formData.imagePreview || getImageUrl(formData.image)} alt="Full Preview" />
                            <button className="close-modal">×</button>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

export default EventForm;
