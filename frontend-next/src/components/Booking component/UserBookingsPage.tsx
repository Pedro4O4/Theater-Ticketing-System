"use client";
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import api from '@/services/api';
import ConfirmationDialog from '../AdminComponent/ConfirmationDialog';
import CancelSeatsModal from './CancelSeatsModal';
import RequestCancellationModal from './RequestCancellationModal';
import { getSafeExternalUrl } from '@/utils/url';
import { motion, AnimatePresence } from 'framer-motion';
import { FiCalendar, FiMapPin, FiClock, FiTrash2, FiEye, FiAlertCircle, FiCheckCircle, FiUploadCloud, FiGrid, FiCopy, FiRotateCcw, FiExternalLink } from 'react-icons/fi';
import { toast } from 'react-toastify';
import { useLanguage } from '@/contexts/LanguageContext';
import { formatCountdown, secondsUntil, toClientDeadline } from '@/utils/countdown';
import './UserBookingPage.css';

interface Booking {
    _id: string;
    eventId: string;
    userId: string;
    numberOfTickets: number;
    totalPrice: number;
    status: 'pending' | 'confirmed' | 'canceled' | 'rejected';
    selectedSeats?: { section: string; row: string; seatNumber: number; seatType?: string; price?: number; seatLabel?: string; attendeeFirstName?: string; attendeeLastName?: string; attendeePhone?: string }[];
    createdAt: string;
    pendingExpiresAt?: string;
    /** Time left to pay, measured by the server; null when no deadline is running. */
    pendingRemainingMs?: number | null;
    isReceiptUploaded?: boolean;
    instapayReceipt?: string;
    hasTheaterSeating?: boolean;
    cancellationRequest?: {
        status: 'none' | 'pending' | 'approved' | 'rejected';
        requestedAt?: string;
        reason?: string;
        seatsToCancel?: { row: string; seatNumber: number; section: string; seatLabel?: string }[];
        cancelAll?: boolean;
    };
}

interface EventData {
    _id: string;
    title: string;
    date: string;
    location: string;
    image: string;
    ticketPrice: number;
    cancellationDeadline?: string;
    startTime?: string;
    endTime?: string;
    organizerId?: {
        _id: string;
        name: string;
        instapayNumber?: string;
        instapayQR?: string;
        instapayLink?: string;
    };
}

interface UserBookingsPageProps {
    isPrevious?: boolean;
}

const UserBookingsPage: React.FC<UserBookingsPageProps> = ({ isPrevious = false }) => {
    const router = useRouter();
    const { t, language, isRTL } = useLanguage();
    const [bookings, setBookings] = useState<Booking[]>([]);
    const [eventDetails, setEventDetails] = useState<Record<string, EventData>>({});
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [deleteBookingId, setDeleteBookingId] = useState<string | null>(null);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [cancellationLoading, setCancellationLoading] = useState(false);
    const [copiedNumber, setCopiedNumber] = useState<string | null>(null);

    // Cancel seats modal (for pending bookings with theater seating)
    const [cancelSeatsBookingId, setCancelSeatsBookingId] = useState<string | null>(null);
    const [showCancelSeatsModal, setShowCancelSeatsModal] = useState(false);
    const [cancelSeatsLoading, setCancelSeatsLoading] = useState(false);

    // Request cancellation modal (for confirmed bookings)
    const [requestCancelBookingId, setRequestCancelBookingId] = useState<string | null>(null);
    const [showRequestCancelModal, setShowRequestCancelModal] = useState(false);
    const [requestCancelLoading, setRequestCancelLoading] = useState(false);
    const [scannedSeatKeys, setScannedSeatKeys] = useState<Set<string>>(new Set());

    const [timers, setTimers] = useState<Record<string, string>>({});
    // Payment deadlines on this device's clock, fixed when the list was fetched.
    const [deadlines, setDeadlines] = useState<Record<string, number>>({});

    useEffect(() => {
        fetchBookings();
        // Both current and previous booking routes mount separate component instances.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (loading || isPrevious) return;
        const paymentId = new URLSearchParams(window.location.search).get('payment');
        if (!paymentId) return;
        const target = document.getElementById(`pending-payment-${paymentId}`);
        if (target) {
            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            target.focus({ preventScroll: true });
        }
    }, [loading, bookings, isPrevious]);

    useEffect(() => {
        const updateTimers = () => {
            const newTimers: Record<string, string> = {};
            const now = Date.now();
            const expiredIds: string[] = [];

            bookings.forEach(booking => {
                const deadline = deadlines[booking._id];
                if (booking.status === 'pending' && deadline !== undefined) {
                    if (deadline > now) {
                        newTimers[booking._id] = formatCountdown(secondsUntil(deadline, now));
                    } else {
                        newTimers[booking._id] = 'Expired';
                        expiredIds.push(booking._id);
                    }
                }
            });
            setTimers(newTimers);
            // Update expired bookings via setState instead of direct mutation
            if (expiredIds.length > 0) {
                setBookings(prev =>
                    prev.map(b =>
                        expiredIds.includes(b._id) ? { ...b, status: 'canceled' } : b
                    )
                );
            }
        };

        updateTimers();
        const interval = setInterval(updateTimers, 1000);
        return () => clearInterval(interval);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [bookings.length, deadlines]);

    const fetchBookings = async () => {
        try {
            setLoading(true);
            const response = await api.get('/user/bookings');

            let bookingsData: Booking[] = [];
            if (response.data.success !== undefined) {
                bookingsData = response.data.data;
            } else if (Array.isArray(response.data)) {
                bookingsData = response.data;
            }


            // Extract and map event details
            const events: Record<string, EventData> = {};
            const missingEventIds: string[] = [];

            bookingsData.forEach(booking => {
                const eventVal = booking.eventId;
                if (typeof eventVal === 'object' && eventVal !== null) {
                    const id = (eventVal as any)._id || (eventVal as any).id;
                    if (id) {
                        events[id] = eventVal as any;
                    }
                } else if (typeof eventVal === 'string' && eventVal) {
                    if (!events[eventVal]) {
                        missingEventIds.push(eventVal);
                    }
                }
            });

            // Fetch only events that weren't populated
            const uniqueMissingIds = Array.from(new Set(missingEventIds));

            if (uniqueMissingIds.length > 0) {
                await Promise.all(
                    uniqueMissingIds.map(async (eventId) => {
                        try {
                            const eventResp = await api.get(`/event/${eventId}`);
                            const data = eventResp.data.success ? eventResp.data.data : eventResp.data;
                            if (data) {
                                events[eventId] = data;
                            }
                        } catch (err) {
                            console.error(`Error fetching event ${eventId}:`, err);
                        }
                    })
                );
            }

            // Re-filter bookings based on active vs expired events
            const now = new Date();
            const relevantBookings = bookingsData.filter(booking => {
                const bEventId = typeof booking.eventId === 'object' ? (booking.eventId as any)._id : booking.eventId;
                const event = events[bEventId];
                if (!event || !event.date) return false;

                const eventDate = new Date(event.date);
                const expirationDate = new Date(eventDate.getTime() + 24 * 60 * 60 * 1000);
                const isExpired = now >= expirationDate;

                return isPrevious ? isExpired : !isExpired;
            });

            const nextDeadlines: Record<string, number> = {};
            relevantBookings.forEach(booking => {
                const deadline = toClientDeadline(booking.pendingRemainingMs, booking.pendingExpiresAt);
                if (deadline !== null) nextDeadlines[booking._id] = deadline;
            });

            setEventDetails(events);
            setDeadlines(nextDeadlines);
            setBookings(relevantBookings);
        } catch (err: any) {
            console.error("Error fetching bookings:", err);
            setError(err.response?.data?.message || "Failed to load bookings");
        } finally {
            setLoading(false);
        }
    };

    const handleCancelClick = (bookingId: string) => {
        const booking = bookings.find(b => b._id === bookingId);
        if (booking?.hasTheaterSeating && booking.selectedSeats && booking.selectedSeats.length > 0) {
            // Open seat selection modal for theater seating bookings
            setCancelSeatsBookingId(bookingId);
            setShowCancelSeatsModal(true);
        } else {
            // Non-theater booking: use simple confirmation
            setDeleteBookingId(bookingId);
            setShowDeleteConfirm(true);
        }
    };

    const handleCancelSeatsConfirm = async (seatKeys: string[], cancelAll: boolean) => {
        if (!cancelSeatsBookingId) return;
        try {
            setCancelSeatsLoading(true);
            await api.post(`/booking/${cancelSeatsBookingId}/cancel-seats`, { seatKeys, cancelAll });
            toast.success(cancelAll ? 'Booking cancelled successfully' : 'Selected seats cancelled successfully');
            setShowCancelSeatsModal(false);
            setCancelSeatsBookingId(null);
            fetchBookings();
        } catch (err: any) {
            console.error('Error cancelling seats:', err);
            toast.error(err.response?.data?.message || 'Failed to cancel seats');
        } finally {
            setCancelSeatsLoading(false);
        }
    };

    const handleRequestCancellationClick = async (bookingId: string) => {
        // Fetch scanned seats for confirmed bookings
        const booking = bookings.find(b => b._id === bookingId);
        if (booking?.status === 'confirmed') {
            try {
                const res = await api.get(`/tickets/booking/${bookingId}`);
                const tickets = res.data?.tickets || [];
                const scanned = new Set<string>(
                    tickets.filter((t: any) => t.isScanned).map((t: any) => `${t.section}-${t.seatRow}-${t.seatNumber}`)
                );
                setScannedSeatKeys(scanned);
            } catch {
                setScannedSeatKeys(new Set());
            }
        } else {
            setScannedSeatKeys(new Set());
        }
        setRequestCancelBookingId(bookingId);
        setShowRequestCancelModal(true);
    };

    const renderGeneralAdmissionCancellation = (booking: Booking, isPastDeadline: boolean) => {
        if (booking.status !== 'confirmed' || booking.hasTheaterSeating || isPrevious) return null;
        const requestStatus = booking.cancellationRequest?.status;
        if (requestStatus === 'pending') {
            return (
                <span style={{
                    display: 'flex', alignItems: 'center', gap: '6px',
                    padding: '0.5rem 1rem', borderRadius: '8px',
                    background: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24',
                    border: '1px solid rgba(245, 158, 11, 0.3)',
                    fontSize: '0.85rem', fontWeight: 600,
                }}>
                    <FiClock size={14} /> {t('booking.cancellationPending')}
                </span>
            );
        }
        if (requestStatus === 'approved') return null;
        if (isPastDeadline) {
            return <span style={{ fontSize: '0.85rem', color: '#ef4444', fontStyle: 'italic', padding: '0.5rem 0' }}>{t('booking.deadlinePassed')}</span>;
        }
        return (
            <button
                onClick={() => handleRequestCancellationClick(booking._id)}
                style={{
                    display: 'flex', alignItems: 'center', gap: '6px',
                    padding: '0.5rem 1rem', borderRadius: '8px',
                    background: 'rgba(245, 158, 11, 0.1)', color: '#fbbf24',
                    border: '1px solid rgba(245, 158, 11, 0.3)', cursor: 'pointer',
                    fontSize: '0.85rem', fontWeight: 500, transition: 'all 0.2s'
                }}
            >
                <FiRotateCcw size={14} /> {t('booking.requestCancellation')}
            </button>
        );
    };

    const handleRequestCancellationConfirm = async (seatKeys: string[], cancelAll: boolean, reason: string) => {
        if (!requestCancelBookingId) return;
        try {
            setRequestCancelLoading(true);
            await api.post(`/booking/${requestCancelBookingId}/request-cancellation`, {
                seatKeys,
                cancelAll,
                reason,
            });
            toast.success('Cancellation request submitted! The organizer will review it.');
            setShowRequestCancelModal(false);
            setRequestCancelBookingId(null);
            fetchBookings();
        } catch (err: any) {
            console.error('Error requesting cancellation:', err);
            toast.error(err.response?.data?.message || 'Failed to submit cancellation request');
        } finally {
            setRequestCancelLoading(false);
        }
    };

    const confirmCancel = async () => {
        if (!deleteBookingId) return;
        try {
            setCancellationLoading(true);
            await api.delete(`/booking/${deleteBookingId}`);

            // Remove from local state so it disappears from the list
            setBookings(prev => prev.filter(b => b._id !== deleteBookingId));

            toast.success("Booking cancelled successfully");
            setShowDeleteConfirm(false);
        } catch (err: any) {
            console.error("Error canceling booking:", err);
            toast.error(err.response?.data?.message || err.message);
        } finally {
            setCancellationLoading(false);
        }
    };

    const handleUploadClick = (bookingId: string) => {
        router.push(`/bookings/${bookingId}/upload-receipt`);
    };

    const formatDate = (dateString: string) => {
        return new Date(dateString).toLocaleDateString('en-US', {
            timeZone: 'Africa/Cairo',
            weekday: 'short',
            month: 'short',
            day: 'numeric',
            year: 'numeric'
        });
    };

    const formatSeatLabel = (seat: { section: string; seatLabel?: string; row: string; seatNumber: number; attendeeFirstName?: string; attendeeLastName?: string }) => {
        let side = '';
        if (seat.section === 'Left' || seat.section?.includes('Left')) {
            side = language === 'ar' ? ` (${t('tickets.leftSide')})` : ' (Left Side)';
        } else if (seat.section === 'Right' || seat.section?.includes('Right')) {
            side = language === 'ar' ? ` (${t('tickets.rightSide')})` : ' (Right Side)';
        }
        
        const label = seat.seatLabel || `${seat.row}${side} ${seat.seatNumber}`;
        const attendee = (seat.attendeeFirstName || seat.attendeeLastName) 
            ? ` (${seat.attendeeFirstName || ''} ${seat.attendeeLastName || ''}`.trim() + ')'
            : '';
        return label + attendee;
    };

    if (loading) return (
        <div className="bookings-page-loading">
            <div className="spinner"></div>
            <p>Loading your bookings...</p>
        </div>
    );

    if (error) return (
        <div className="bookings-page-error">
            <FiAlertCircle size={48} />
            <p>{error}</p>
            <button onClick={fetchBookings}>Try Again</button>
        </div>
    );

    return (
        <div className="user-bookings-container">
            <div className="bookings-hero">
                <h1>{isPrevious ? t('bookings.previousTitle') : t('bookings.currentTitle')}</h1>
                <p>{isPrevious ? t('bookings.previousSubtitle') : t('bookings.currentSubtitle')}</p>
                <div style={{ marginTop: '20px', display: 'flex', gap: '12px' }}>
                    <Link
                        href="/bookings"
                        style={{
                            padding: '10px 20px',
                            background: !isPrevious ? 'rgba(139, 92, 246, 0.2)' : 'rgba(255, 255, 255, 0.05)',
                            color: !isPrevious ? '#a78bfa' : '#9ca3af',
                            borderRadius: '12px',
                            border: `1px solid ${!isPrevious ? 'rgba(139, 92, 246, 0.4)' : 'transparent'}`,
                            textDecoration: 'none',
                            fontWeight: 600,
                            letterSpacing: '0.5px'
                        }}
                    >
                        {t('bookings.activeBookings')}
                    </Link>
                    <Link
                        href="/bookings/previous"
                        style={{
                            padding: '10px 20px',
                            background: isPrevious ? 'rgba(139, 92, 246, 0.2)' : 'rgba(255, 255, 255, 0.05)',
                            color: isPrevious ? '#a78bfa' : '#9ca3af',
                            borderRadius: '12px',
                            border: `1px solid ${isPrevious ? 'rgba(139, 92, 246, 0.4)' : 'transparent'}`,
                            textDecoration: 'none',
                            fontWeight: 600,
                            letterSpacing: '0.5px'
                        }}
                    >
                        {t('bookings.previousBookings')}
                    </Link>
                </div>
                {!isPrevious && (
                    <div className="hero-stats">
                        <div className="stat-card">
                            <span className="stat-value">{bookings.length}</span>
                            <span className="stat-label">Total Active</span>
                        </div>
                        <div className="stat-card">
                            <span className="stat-value">{bookings.filter(b => b.status === 'confirmed').length}</span>
                            <span className="stat-label">Confirmed Active</span>
                        </div>
                    </div>
                )}
            </div>

            {/* Pending bookings banner at top */}
            {(() => {
                const pendingBookings = bookings.filter(b => b.status === 'pending' && !b.isReceiptUploaded);
                if (pendingBookings.length === 0) return null;
                return (
                    <motion.div
                        initial={{ opacity: 0, y: -10 }}
                        animate={{ opacity: 1, y: 0 }}
                        style={{
                            margin: '0 0 28px', padding: '24px', borderRadius: '20px',
                            background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.14), rgba(239, 68, 68, 0.10))',
                            border: '1px solid rgba(245, 158, 11, 0.4)',
                            backdropFilter: 'blur(10px)'
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '18px', color: '#fbbf24', fontWeight: 700, fontSize: '1.3rem' }}>
                            <FiAlertCircle size={26} />
                            {t('pending.header')
                                .replace('{count}', pendingBookings.length.toString())
                                .replace('{plural}', pendingBookings.length > 1 ? (language === 'ar' ? 'ات' : 's') : '')
                            }
                        </div>

                        {pendingBookings.map(booking => {
                            const bEventId = typeof booking.eventId === 'object' ? (booking.eventId as any)._id : booking.eventId;
                            const event = eventDetails[bEventId];
                            const timeLeft = timers[booking._id];
                            const instapayQR = event?.organizerId?.instapayQR;
                            const instapayNumber = event?.organizerId?.instapayNumber ?? '';
                            const instapayLink = getSafeExternalUrl(event?.organizerId?.instapayLink);

                            return (
                                <div key={booking._id} id={`pending-payment-${booking._id}`} tabIndex={-1} style={{
                                    scrollMarginTop: '90px',
                                    padding: '20px', borderRadius: '16px', marginBottom: '14px',
                                    background: 'rgba(0,0,0,0.2)', border: '1px solid rgba(255,255,255,0.08)'
                                }}>
                                    {/* Event info + timer */}
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
                                        <div style={{ flex: 1, minWidth: '200px' }}>
                                            <strong style={{ 
                                                fontSize: '1.2rem', 
                                                display: 'block', 
                                                marginBottom: '4px',
                                                whiteSpace: 'nowrap',
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                                maxWidth: '100%'
                                            }} title={event?.title}>{event?.title || t('home.featured.event')}</strong>
                                            <span style={{ display: 'flex', alignItems: 'center', gap: '16px', fontSize: '1rem', color: '#d1d5db', flexWrap: 'wrap' }}>
                                                <span style={{ fontWeight: 700, color: '#fbbf24', fontSize: '1.1rem' }}>{booking.totalPrice.toFixed(2)} EGP</span>
                                                <span>{booking.numberOfTickets} {booking.numberOfTickets > 1 ? t('gen.tickets') : t('gen.ticket')}</span>
                                                {booking.selectedSeats && booking.selectedSeats.length > 0 && (
                                                    <span style={{ color: '#a78bfa' }}>
                                                        {t('pending.seats')}{' '}
                                                        {booking.selectedSeats.map(formatSeatLabel).join(', ')}
                                                    </span>
                                                )}
                                            </span>
                                        </div>
                                        {timeLeft && timeLeft !== 'Expired' && (
                                            <span style={{
                                                display: 'flex', alignItems: 'center', gap: '6px',
                                                padding: '6px 16px', borderRadius: '24px',
                                                background: 'rgba(245, 158, 11, 0.25)', color: '#f59e0b',
                                                fontSize: '1.1rem', fontWeight: 700
                                            }}>
                                                <FiClock size={18} /> {timeLeft}
                                            </span>
                                        )}
                                        {timeLeft === 'Expired' && (
                                            <span style={{ padding: '6px 16px', borderRadius: '24px', background: 'rgba(239, 68, 68, 0.25)', color: '#ef4444', fontSize: '1rem', fontWeight: 700 }}>{t('pending.expired')}</span>
                                        )}
                                    </div>

                                    {/* Payment info text */}
                                    <p style={{ fontSize: '0.95rem', color: '#e5e7eb', margin: '0 0 16px', lineHeight: 1.5 }}>
                                        {t('pending.instruction').replace('{total}', booking.totalPrice.toFixed(2))}
                                    </p>

                                    {/* InstaPay QR image + number */}
                                    {(instapayQR || instapayNumber) && (
                                        <div style={{
                                            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px',
                                            margin: '12px 0 16px', padding: '16px',
                                            background: 'rgba(255,255,255,0.03)', borderRadius: '12px',
                                            border: '1px solid rgba(139, 92, 246, 0.2)'
                                        }}>
                                            {instapayQR && (
                                                <img
                                                    src={instapayQR}
                                                    alt="InstaPay QR"
                                                    style={{
                                                        width: '220px', height: '220px', objectFit: 'contain',
                                                        borderRadius: '10px', border: '2px solid rgba(139, 92, 246, 0.4)'
                                                    }}
                                                />
                                            )}
                                            <div style={{ width: '100%' }}>
                                                {instapayNumber && (
                                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                                        <span style={{ fontSize: '0.8rem', color: '#9ca3af' }}>{t('payment.instapay.number')}</span>
                                                        <span style={{ fontWeight: 700, fontSize: '0.95rem', letterSpacing: '0.4px' }}>{instapayNumber}</span>
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                navigator.clipboard.writeText(instapayNumber).catch(() => {
                                                                    const ta = document.createElement('textarea'); ta.value = instapayNumber; ta.style.position = 'fixed'; ta.style.left = '-9999px'; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
                                                                });
                                                                setCopiedNumber(booking._id);
                                                                toast.success(t('gen.copied'));
                                                                setTimeout(() => setCopiedNumber(null), 2000);
                                                            }}
                                                            style={{
                                                                background: copiedNumber === booking._id ? 'rgba(16, 185, 129, 0.2)' : 'rgba(139, 92, 246, 0.15)',
                                                                border: '1px solid ' + (copiedNumber === booking._id ? 'rgba(16, 185, 129, 0.4)' : 'rgba(139, 92, 246, 0.3)'),
                                                                color: copiedNumber === booking._id ? '#10b981' : '#a78bfa',
                                                                cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px',
                                                                fontSize: '0.8rem', fontWeight: 600, padding: '4px 10px', borderRadius: '8px',
                                                                transition: 'all 0.2s'
                                                            }}
                                                        >
                                                            <FiCopy size={13} /> {copiedNumber === booking._id ? t('gen.copied') : t('gen.copy')}
                                                        </button>
                                                    </div>
                                                )}
                                                {instapayQR && (
                                                    <p style={{ fontSize: '0.78rem', color: '#9ca3af', margin: '6px 0 0', textAlign: 'center' }}>
                                                        {t('payment.instapay.qrInstructions').replace('{total}', booking.totalPrice.toFixed(2))}
                                                    </p>
                                                )}
                                            </div>
                                        </div>
                                    )}

                                    {instapayLink && (
                                        <div style={{
                                            marginBottom: '16px',
                                            display: 'flex',
                                            justifyContent: 'center'
                                        }}>
                                            <a
                                                href={instapayLink}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                style={{
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: '8px',
                                                    padding: '12px 24px',
                                                    background: 'rgba(16, 185, 129, 0.15)',
                                                    color: '#10b981',
                                                    border: '1px solid rgba(16, 185, 129, 0.3)',
                                                    borderRadius: '12px',
                                                    textDecoration: 'none',
                                                    fontWeight: 600,
                                                    transition: 'all 0.2s',
                                                    boxShadow: '0 4px 15px rgba(16, 185, 129, 0.1)'
                                                }}
                                                onMouseOver={(e) => {
                                                    e.currentTarget.style.background = 'rgba(16, 185, 129, 0.25)';
                                                    e.currentTarget.style.transform = 'translateY(-2px)';
                                                }}
                                                onMouseOut={(e) => {
                                                    e.currentTarget.style.background = 'rgba(16, 185, 129, 0.15)';
                                                    e.currentTarget.style.transform = 'translateY(0)';
                                                }}
                                            >
                                                <FiExternalLink /> {t('payment.instapay.link')}
                                            </a>
                                        </div>
                                    )}

                                    <div style={{ display: 'flex', gap: '12px' }}>
                                        <motion.button
                                            onClick={() => handleCancelClick(booking._id)}
                                            whileHover={{ scale: 1.02 }}
                                            whileTap={{ scale: 0.98 }}
                                            style={{
                                                flex: 1,
                                                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px',
                                                padding: '14px', borderRadius: '12px',
                                                background: 'rgba(239, 68, 68, 0.15)', color: '#ef4444',
                                                border: '1px solid rgba(239, 68, 68, 0.3)', cursor: 'pointer', fontSize: '1rem', fontWeight: 700,
                                                transition: 'all 0.2s'
                                            }}
                                        >
                                            <FiTrash2 size={20} /> {t('pending.cancel')}
                                        </motion.button>

                                        <motion.button
                                            onClick={() => handleUploadClick(booking._id)}
                                            whileHover={{ scale: 1.02 }}
                                            whileTap={{ scale: 0.98 }}
                                            style={{
                                                flex: 2,
                                                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px',
                                                padding: '14px', borderRadius: '12px',
                                                background: 'linear-gradient(135deg, #8b5cf6, #6d28d9)', color: 'white',
                                                border: 'none', cursor: 'pointer', fontSize: '1rem', fontWeight: 700,
                                                boxShadow: '0 6px 20px rgba(139, 92, 246, 0.35)',
                                                letterSpacing: '0.3px'
                                            }}
                                        >
                                            <FiUploadCloud size={20} /> {t('pending.uploadNow')}
                                        </motion.button>
                                    </div>
                                </div>
                            );
                        })}
                    </motion.div>
                );
            })()}

            {bookings.length === 0 ? (
                <div className="empty-bookings">
                    <div className="empty-icon"><FiCalendar size={60} /></div>
                    <h3>{t('bookings.noBookings')}</h3>
                    <p>{t('bookings.noBookingsDesc')}</p>
                    <Link href="/events" className="browse-btn">{t('bookings.browseEvents')}</Link>
                </div>
            ) : (
                <div className="bookings-grid">
                    <AnimatePresence>
                        {bookings.map((booking, index) => {
                            const eventId = typeof booking.eventId === 'object' ? (booking.eventId as any)._id : booking.eventId;
                            const event = eventDetails[eventId];
                            const isCancelled = booking.status === 'canceled';
                            const isRejected = booking.status === 'rejected';
                            const isPending = booking.status === 'pending';
                            const timeLeft = timers[booking._id];
                            const isPastCancellationDeadline = event?.cancellationDeadline
                                ? new Date() > new Date(event.cancellationDeadline)
                                : false;

                            return (
                                <motion.div
                                    key={booking._id}
                                    className={`booking-card ${isCancelled ? 'cancelled' : ''} ${isPending ? 'pending' : ''} ${isRejected ? 'rejected' : ''}`}
                                    initial={{ opacity: 0, y: 20 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ delay: index * 0.05 }}
                                >
                                    <div className="booking-status-badge">
                                        {isCancelled ? t('status.canceled') : isPending ? (
                                            <>
                                                {t('status.pending')}
                                                {timeLeft && timeLeft !== 'Expired' && !booking.isReceiptUploaded && (
                                                    <span className="booking-timer">
                                                        <FiClock size={12} /> {timeLeft}
                                                    </span>
                                                )}
                                            </>
                                        ) : isRejected ? t('status.rejected') : t('status.confirmed')}
                                    </div>

                                    <div className="booking-card-header">
                                        <h3 style={{
                                            whiteSpace: 'nowrap',
                                            overflow: 'hidden',
                                            textOverflow: 'ellipsis',
                                            maxWidth: '100%'
                                        }} title={event?.title}>{event?.title || (loading ? t('gen.loading') : t('booking.eventNotFound'))}</h3>
                                    </div>

                                    <div className="booking-card-body">
                                        <div className="info-item">
                                            <FiCalendar />
                                            <span>{event ? formatDate(event.date) : '...'}</span>
                                        </div>
                                        {event?.startTime && (
                                            <div className="info-item">
                                                <FiClock />
                                                <span>{event.startTime} {event.endTime ? ` - ${event.endTime}` : ''}</span>
                                            </div>
                                        )}
                                        <div className="info-item">
                                            <FiMapPin />
                                            <span>{event?.location || '...'}</span>
                                        </div>
                                        <div className="info-item">
                                            <FiClock />
                                            <span>{t('booking.bookedOn')} {formatDate(booking.createdAt)}</span>
                                        </div>
                                        {event?.cancellationDeadline && (
                                            <div className="info-item" style={{ color: isPastCancellationDeadline ? '#ef4444' : '#f59e0b' }}>
                                                <FiAlertCircle />
                                                <span>{t('booking.cancelBefore')} {new Date(event.cancellationDeadline).toLocaleString(language === 'ar' ? 'ar-EG' : 'en-US', { timeZone: 'Africa/Cairo', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                                            </div>
                                        )}

                                        {isPending && booking.isReceiptUploaded && (
                                            <div style={{
                                                margin: '12px 0', padding: '10px 14px', borderRadius: '10px',
                                                background: 'rgba(16, 185, 129, 0.1)', border: '1px solid rgba(16, 185, 129, 0.3)',
                                                display: 'flex', alignItems: 'center', gap: '8px', color: '#10b981', fontSize: '0.85rem', fontWeight: 600
                                            }}>
                                                <FiCheckCircle size={16} /> {t('booking.receiptUploaded')}
                                            </div>
                                        )}

                                        <div className="booking-summary">
                                            <div className="summary-row">
                                                <span>{t('booking.tickets')}</span>
                                                <strong>{booking.numberOfTickets}</strong>
                                            </div>
                                            {booking.selectedSeats && booking.selectedSeats.length > 0 && (
                                                <div className="summary-row seats">
                                                    <span>{t('gen.seats')}</span>
                                                    <div className="seats-list">
                                                        {booking.selectedSeats.map(formatSeatLabel).join(', ')}
                                                    </div>
                                                </div>
                                            )}
                                            <div className="summary-row total">
                                                <span>{t('booking.totalPrice')}</span>
                                                <strong>{booking.totalPrice.toFixed(2)} EGP</strong>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="booking-card-footer">
                                        <Link href={`/bookings/${booking._id}`} className="view-details-btn">
                                            <FiEye /> {t('booking.details')}
                                        </Link>
                                        {/* Direct cancel for confirmed bookings has been removed; users should use the request cancellation flow instead */}
                                        {!isCancelled && isPending && booking.isReceiptUploaded && booking.hasTheaterSeating && (
                                            <>
                                                {booking.cancellationRequest?.status === 'pending' && (
                                                    <span style={{
                                                        display: 'flex', alignItems: 'center', gap: '6px',
                                                        padding: '0.5rem 1rem', borderRadius: '8px',
                                                        background: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24',
                                                        border: '1px solid rgba(245, 158, 11, 0.3)',
                                                        fontSize: '0.85rem', fontWeight: 600,
                                                    }}>
                                                        <FiClock size={14} /> {t('booking.cancellationPending')}
                                                    </span>
                                                )}
                                                {(() => {
                                                    const pendingKeys = new Set(
                                                        (booking.cancellationRequest?.seatsToCancel || []).map(s => `${s.section}-${s.row}-${s.seatNumber}`)
                                                    );
                                                    const unrequestedSeats = (booking.selectedSeats || []).filter(s => !pendingKeys.has(`${s.section}-${s.row}-${s.seatNumber}`));
                                                    const showButton = booking.cancellationRequest?.status !== 'pending'
                                                        || (booking.cancellationRequest?.status === 'pending' && unrequestedSeats.length > 0);

                                                    if (!showButton) return null;

                                                    if (isPastCancellationDeadline) {
                                                        return <span style={{ fontSize: '0.85rem', color: '#ef4444', fontStyle: 'italic', padding: '0.5rem 0' }}>{t('booking.deadlinePassed')}</span>;
                                                    }

                                                    return (
                                                        <button
                                                            onClick={() => handleRequestCancellationClick(booking._id)}
                                                            style={{
                                                                display: 'flex', alignItems: 'center', gap: '6px',
                                                                padding: '0.5rem 1rem', borderRadius: '8px',
                                                                background: 'rgba(245, 158, 11, 0.1)', color: '#fbbf24',
                                                                border: '1px solid rgba(245, 158, 11, 0.3)', cursor: 'pointer',
                                                                fontSize: '0.85rem', fontWeight: 500, transition: 'all 0.2s'
                                                            }}
                                                        >
                                                            <FiRotateCcw size={14} /> {booking.cancellationRequest?.status === 'pending' ? t('booking.cancelMore') : t('booking.requestCancellation')}
                                                        </button>
                                                    );
                                                })()}
                                            </>
                                        )}
                                        {isPending && !booking.isReceiptUploaded && (
                                            <div style={{ display: 'flex', gap: '8px', width: '100%' }}>
                                                <button
                                                    onClick={() => handleCancelClick(booking._id)}
                                                    style={{
                                                        display: 'flex', alignItems: 'center', gap: '6px',
                                                        padding: '0.5rem 1rem', borderRadius: '8px',
                                                        background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444',
                                                        border: '1px solid rgba(239, 68, 68, 0.3)', cursor: 'pointer',
                                                        fontSize: '0.85rem', fontWeight: 500, transition: 'all 0.2s',
                                                        flex: 1, justifyContent: 'center'
                                                    }}
                                                >
                                                    <FiTrash2 size={14} /> {t('gen.cancel')}
                                                </button>
                                                <button
                                                    onClick={() => handleUploadClick(booking._id)}
                                                    className="upload-receipt-btn"
                                                    style={{
                                                        display: 'flex', alignItems: 'center', gap: '6px',
                                                        padding: '0.5rem 1rem', borderRadius: '8px',
                                                        background: 'rgba(139, 92, 246, 0.2)', color: '#a78bfa',
                                                        border: '1px solid rgba(139, 92, 246, 0.4)', cursor: 'pointer',
                                                        fontSize: '0.85rem', fontWeight: 500, transition: 'all 0.2s',
                                                        flex: 2, justifyContent: 'center'
                                                    }}
                                                >
                                                    <FiUploadCloud /> {t('pending.uploadNow')}
                                                </button>
                                            </div>
                                        )}
                                        {booking.status === 'confirmed' && booking.hasTheaterSeating && !isPrevious && (
                                            <Link
                                                href={`/bookings/${booking._id}/tickets`}
                                                className="view-tickets-btn"
                                                style={{
                                                    display: 'flex', alignItems: 'center', gap: '6px',
                                                    padding: '0.5rem 1rem', borderRadius: '8px',
                                                    background: 'linear-gradient(135deg, #8b5cf6, #6d28d9)', color: 'white',
                                                    border: 'none', cursor: 'pointer', textDecoration: 'none',
                                                    fontSize: '0.85rem', fontWeight: 600, transition: 'all 0.2s',
                                                    boxShadow: '0 2px 10px rgba(139, 92, 246, 0.3)'
                                                }}
                                            >
                                                <FiGrid /> {t('booking.viewTickets')}
                                            </Link>
                                        )}
                                        {booking.status === 'confirmed' && booking.hasTheaterSeating && (
                                            <>
                                                {booking.cancellationRequest?.status === 'pending' && (
                                                    <span style={{
                                                        display: 'flex', alignItems: 'center', gap: '6px',
                                                        padding: '0.5rem 1rem', borderRadius: '8px',
                                                        background: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24',
                                                        border: '1px solid rgba(245, 158, 11, 0.3)',
                                                        fontSize: '0.85rem', fontWeight: 600,
                                                    }}>
                                                        <FiClock size={14} /> Cancellation Pending
                                                    </span>
                                                )}
                                                {booking.cancellationRequest?.status === 'rejected' && !isPastCancellationDeadline && !isPrevious && (
                                                    <button
                                                        onClick={() => handleRequestCancellationClick(booking._id)}
                                                        style={{
                                                            display: 'flex', alignItems: 'center', gap: '6px',
                                                            padding: '0.5rem 1rem', borderRadius: '8px',
                                                            background: 'rgba(239, 68, 68, 0.1)', color: '#fca5a5',
                                                            border: '1px solid rgba(239, 68, 68, 0.3)', cursor: 'pointer',
                                                            fontSize: '0.85rem', fontWeight: 500, transition: 'all 0.2s'
                                                        }}
                                                    >
                                                        <FiRotateCcw size={14} /> {t('booking.requestCancellation')}
                                                    </button>
                                                )}
                                                {(() => {
                                                    if (isPrevious) return null;
                                                    const pendingKeys = new Set(
                                                        (booking.cancellationRequest?.seatsToCancel || []).map(s => `${s.section}-${s.row}-${s.seatNumber}`)
                                                    );
                                                    const unrequestedSeats = (booking.selectedSeats || []).filter(s => !pendingKeys.has(`${s.section}-${s.row}-${s.seatNumber}`));

                                                    if (isPastCancellationDeadline && booking.cancellationRequest?.status !== 'rejected') {
                                                        return <span style={{ fontSize: '0.85rem', color: '#ef4444', fontStyle: 'italic', padding: '0.5rem 0' }}>{t('booking.deadlinePassed')}</span>;
                                                    }

                                                    if (booking.cancellationRequest?.status === 'pending' && unrequestedSeats.length > 0) {
                                                        return (
                                                            <button
                                                                onClick={() => handleRequestCancellationClick(booking._id)}
                                                                style={{
                                                                    display: 'flex', alignItems: 'center', gap: '6px',
                                                                    padding: '0.5rem 1rem', borderRadius: '8px',
                                                                    background: 'rgba(245, 158, 11, 0.1)', color: '#fbbf24',
                                                                    border: '1px solid rgba(245, 158, 11, 0.3)', cursor: 'pointer',
                                                                    fontSize: '0.85rem', fontWeight: 500, transition: 'all 0.2s'
                                                                }}
                                                            >
                                                                <FiRotateCcw size={14} /> {t('booking.cancelMore')}
                                                            </button>
                                                        );
                                                    }
                                                    if (!booking.cancellationRequest?.status || booking.cancellationRequest.status === 'none') {
                                                        return (
                                                            <button
                                                                onClick={() => handleRequestCancellationClick(booking._id)}
                                                                style={{
                                                                    display: 'flex', alignItems: 'center', gap: '6px',
                                                                    padding: '0.5rem 1rem', borderRadius: '8px',
                                                                    background: 'rgba(245, 158, 11, 0.1)', color: '#fbbf24',
                                                                    border: '1px solid rgba(245, 158, 11, 0.3)', cursor: 'pointer',
                                                                    fontSize: '0.85rem', fontWeight: 500, transition: 'all 0.2s'
                                                                }}
                                                            >
                                                                <FiRotateCcw size={14} /> {t('booking.requestCancellation')}
                                                            </button>
                                                        );
                                                    }
                                                    return null;
                                                })()}
                                            </>
                                        )}
                                        {renderGeneralAdmissionCancellation(booking, isPastCancellationDeadline)}
                                    </div>
                                </motion.div>
                            );
                        })}
                    </AnimatePresence>
                </div>
            )}

            <ConfirmationDialog
                isOpen={showDeleteConfirm}
                title={t('pending.cancel')}
                message={t('pending.cancelConfirm')}
                itemName={(() => {
                    const booking = bookings.find(b => b._id === deleteBookingId);
                    const bEventId = typeof booking?.eventId === 'object' ? (booking?.eventId as any)._id : booking?.eventId;
                    return eventDetails[bEventId || '']?.title;
                })()}
                confirmText={cancellationLoading ? t('gen.processing') : t('gen.confirm')}
                cancelText={t('gen.cancel')}
                variant="danger"
                onConfirm={confirmCancel}
                onCancel={() => setShowDeleteConfirm(false)}
                isLoading={cancellationLoading}
                disabled={cancellationLoading}
            />

            {/* Cancel Seats Modal for pending bookings */}
            {cancelSeatsBookingId && (() => {
                const booking = bookings.find(b => b._id === cancelSeatsBookingId);
                return (
                    <CancelSeatsModal
                        isOpen={showCancelSeatsModal}
                        onClose={() => { setShowCancelSeatsModal(false); setCancelSeatsBookingId(null); }}
                        onConfirm={handleCancelSeatsConfirm}
                        seats={booking?.selectedSeats || []}
                        isLoading={cancelSeatsLoading}
                        bookingType="pending"
                        isRTL={isRTL}
                    />
                );
            })()}

            {/* Request Cancellation Modal for confirmed/pending-receipt bookings */}
            {requestCancelBookingId && (() => {
                const booking = bookings.find(b => b._id === requestCancelBookingId);
                const pendingKeys = new Set(
                    (booking?.cancellationRequest?.status === 'pending'
                        ? booking.cancellationRequest.seatsToCancel || []
                        : []
                    ).map(s => `${s.section}-${s.row}-${s.seatNumber}`)
                );
                const availableSeats = (booking?.selectedSeats || []).filter(
                    s => !pendingKeys.has(`${s.section}-${s.row}-${s.seatNumber}`)
                        && !scannedSeatKeys.has(`${s.section}-${s.row}-${s.seatNumber}`)
                );
                return (
                    <RequestCancellationModal
                        isOpen={showRequestCancelModal}
                        onClose={() => { setShowRequestCancelModal(false); setRequestCancelBookingId(null); }}
                        onConfirm={handleRequestCancellationConfirm}
                        seats={availableSeats}
                        wholeBooking={booking ? !booking.hasTheaterSeating : false}
                        isLoading={requestCancelLoading}
                        isRTL={isRTL}
                    />
                );
            })()}

        </div>
    );
};

export default UserBookingsPage;
