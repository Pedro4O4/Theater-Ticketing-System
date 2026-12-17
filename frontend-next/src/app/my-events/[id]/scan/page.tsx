"use client";
import React, { useState, useEffect, useRef } from 'react';
import { useTicketScanner, type ScanSection } from '@/app/scanner/useTicketScanner';
import { useParams, useRouter } from 'next/navigation';
import api from '@/services/api';
import { ProtectedRoute } from '@/auth/ProtectedRoute';
import { motion, AnimatePresence } from 'framer-motion';
import {
    FiArrowLeft, FiCamera, FiCheckCircle, FiXCircle,
    FiUser, FiPhone, FiMail, FiGrid, FiAlertTriangle,
    FiRefreshCw, FiLoader
} from 'react-icons/fi';
import './scanner.css';

interface ScanResult {
    ticket: any;
    // Omitted by the server for scanner accounts
    userEmail?: string;
    userPhone?: string;
    userName: string;
    seatRow: string;
    seatNumber: number;
    section: string;
    seatType: string;
    seatLabel?: string;
    attendeeFirstName?: string;
    attendeeLastName?: string;
    attendeePhone: string;
    isFree: boolean;
    message: string;
    eventTitle?: string;
    eventDate?: string;
    eventLocation?: string;
    startTime?: string;
    endTime?: string;
}

const organizerQrbox = { width: 250, height: 250 };

interface ScanStats {
    total: number;
    scanned: number;
    remaining: number;
    percentage: number;
}

const QRScannerPage = () => {
    const params = useParams();
    const eventId = params.id as string;
    const router = useRouter();
    const [scanSection, setScanSection] = useState<ScanSection>('main');
    const [stats, setStats] = useState<ScanStats | null>(null);
    const [eventTitle, setEventTitle] = useState('');
    const [eventDate, setEventDate] = useState('');
    const [eventLocation, setEventLocation] = useState('');
    const [startTime, setStartTime] = useState('');
    const [endTime, setEndTime] = useState('');
    const [scanHistory, setScanHistory] = useState<ScanResult[]>([]);
    const {
        isScanning, isVerifying, scanResult, scanError, canRetry,
        startScanner, stopScanner, retryScan, resetScan,
    } = useTicketScanner<ScanResult>({
        elementId: 'qr-scanner-element',
        eventId,
        section: scanSection,
        qrbox: organizerQrbox,
        onResult: (result) => {
            setScanHistory(prev => [result, ...prev.slice(0, 19)]); // Keep last 20
            fetchStats();
        },
    });

    useEffect(() => {
        fetchStats();
        fetchEventInfo();
    }, [eventId]);

    const fetchStats = async () => {
        try {
            const res = await api.get(`/tickets/event/${eventId}/stats`);
            setStats(res.data);
        } catch (err) {
            console.error('Error fetching stats:', err);
        }
    };

    const fetchEventInfo = async () => {
        try {
            const res = await api.get(`/event/${eventId}`);
            const data = res.data.success ? res.data.data : res.data;
            setEventTitle(data.title || '');
            setEventDate(data.date || '');
            setEventLocation(data.location || '');
            setStartTime(data.startTime || '');
            setEndTime(data.endTime || '');
        } catch (err) {
            console.error('Error fetching event:', err);
        }
    };

    return (
        <ProtectedRoute requiredRole="Organizer">
            <div className="scanner-page">
                <div className="scanner-bg-effect"></div>

                <motion.div
                    className="scanner-container"
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                >
                    {/* Header */}
                    <div className="scanner-header">
                        <motion.button
                            className="scanner-back-btn"
                            onClick={() => router.push(`/my-events/${eventId}/bookings`)}
                            whileHover={{ x: -3 }}
                        >
                            <FiArrowLeft size={18} /> Back to Bookings
                        </motion.button>

                        <h1>📷 QR Code Scanner</h1>
                        <h2>{eventTitle}</h2>
                        <div className="scanner-stats" style={{ marginTop: '8px' }}>
                            {eventDate && (
                                <div className="stat-item">
                                    <span className="stat-number" style={{ fontSize: '0.9rem' }}>
                                        {new Date(eventDate).toLocaleDateString('en-US', {
                                            timeZone: 'Africa/Cairo',
                                            year: 'numeric',
                                            month: 'short',
                                            day: 'numeric',
                                        })}
                                    </span>
                                    <span className="stat-label">Date</span>
                                </div>
                            )}
                            {startTime && (
                                <div className="stat-item">
                                    <span className="stat-number" style={{ fontSize: '0.9rem' }}>
                                        {startTime} {endTime ? `- ${endTime}` : ''}
                                    </span>
                                    <span className="stat-label">Time</span>
                                </div>
                            )}
                            {eventLocation && (
                                <div className="stat-item">
                                    <span className="stat-number" style={{ fontSize: '0.9rem' }}>
                                        {eventLocation}
                                    </span>
                                    <span className="stat-label">Location</span>
                                </div>
                            )}
                        </div>

                        {/* Stats Bar */}
                        {stats && (
                            <div className="scanner-stats">
                                <div className="stat-item">
                                    <span className="stat-number">{stats.total}</span>
                                    <span className="stat-label">Total</span>
                                </div>
                                <div className="stat-item scanned">
                                    <span className="stat-number">{stats.scanned}</span>
                                    <span className="stat-label">Scanned</span>
                                </div>
                                <div className="stat-item remaining">
                                    <span className="stat-number">{stats.remaining}</span>
                                    <span className="stat-label">Remaining</span>
                                </div>
                                <div className="stat-item percentage">
                                    <span className="stat-number">{stats.percentage}%</span>
                                    <span className="stat-label">Progress</span>
                                </div>
                            </div>
                        )}
                    </div>

                    <div className="scan-section-picker" role="group" aria-label="Scanning entrance">
                        <button type="button" aria-pressed={scanSection === 'main'} disabled={isScanning || isVerifying} onClick={() => { setScanSection('main'); resetScan(); }}>Main Floor</button>
                        <button type="button" aria-pressed={scanSection === 'balcony'} disabled={isScanning || isVerifying} onClick={() => { setScanSection('balcony'); resetScan(); }}>Balcony</button>
                    </div>
                    <div className="scanner-body">
                        {/* Scanner Area */}
                        <div className="scanner-area">
                            {!isScanning && !isVerifying && !scanResult && !scanError && (
                                <motion.button
                                    className="start-scan-btn"
                                    onClick={startScanner}
                                    whileHover={{ scale: 1.05 }}
                                    whileTap={{ scale: 0.95 }}
                                >
                                    <FiCamera size={48} />
                                    <span>Tap to Open Camera</span>
                                    <small>Point the camera at a ticket QR code</small>
                                </motion.button>
                            )}

                            {isScanning && (
                                <div className="scanner-active">
                                    <div id="qr-scanner-element"></div>
                                    <motion.button
                                        className="stop-scan-btn"
                                        onClick={stopScanner}
                                        whileHover={{ scale: 1.03 }}
                                        whileTap={{ scale: 0.97 }}
                                    >
                                        Stop Scanning
                                    </motion.button>
                                </div>
                            )}

                            {isVerifying && (
                                <div className="scan-verifying" role="status">
                                    <FiLoader size={48} className="scan-verifying-icon" />
                                    <h3>Verifying ticket...</h3>
                                    <p>Waiting for the server. Keep this page open.</p>
                                </div>
                            )}

                            {scanError && !scanResult && !isVerifying && (
                                <div className="scan-error">
                                    <FiAlertTriangle size={48} />
                                    <h3>Scan Error</h3>
                                    <p>{scanError}</p>
                                    {canRetry && (
                                        <motion.button
                                            className="retry-scan-btn"
                                            onClick={retryScan}
                                            whileHover={{ scale: 1.03 }}
                                        >
                                            <FiRefreshCw /> Retry this ticket
                                        </motion.button>
                                    )}
                                    <motion.button
                                        className="retry-scan-btn"
                                        onClick={() => { resetScan(); startScanner(); }}
                                        whileHover={{ scale: 1.03 }}
                                    >
                                        {canRetry ? <><FiCamera /> Scan another ticket</> : <><FiRefreshCw /> Try Again</>}
                                    </motion.button>
                                </div>
                            )}

                            {/* Scan Result */}
                            <AnimatePresence>
                                {scanResult && (
                                    <motion.div
                                        className={`scan-result ${scanResult.isFree ? 'valid' : 'invalid'}`}
                                        initial={{ opacity: 0, scale: 0.9 }}
                                        animate={{ opacity: 1, scale: 1 }}
                                        exit={{ opacity: 0, scale: 0.9 }}
                                    >
                                        <div className="result-icon">
                                            {scanResult.isFree ? (
                                                <FiCheckCircle size={64} className="icon-valid" />
                                            ) : (
                                                <FiXCircle size={64} className="icon-invalid" />
                                            )}
                                        </div>

                                        <p className="result-message">{scanResult.message}</p>

                                        <div className="result-details">
                                            {/* Seat Info */}
                                            <div className="result-section">
                                                <h4><FiGrid size={16} /> Seat Information</h4>
                                                <div className="result-grid">
                                                    <div className="result-field">
                                                        <span className="field-label">Section</span>
                                                        <span className="field-value">{scanResult.section}</span>
                                                    </div>
                                                    <div className="result-field">
                                                        <span className="field-label">Row</span>
                                                        <span className="field-value">{scanResult.seatRow}</span>
                                                    </div>
                                                    <div className="result-field">
                                                        <span className="field-label">Seat Number</span>
                                                        <span className="field-value">{scanResult.seatNumber}</span>
                                                    </div>
                                                    <div className="result-field">
                                                        <span className="field-label">Seat</span>
                                                        <span className="field-value seat-name">
                                                            {scanResult.seatLabel || `${scanResult.seatRow}${scanResult.seatNumber}`}
                                                        </span>
                                                    </div>
                                                    <div className="result-field">
                                                        <span className="field-label">Side</span>
                                                        <span className="field-value">
                                                            {(() => {
                                                                const label = (scanResult.seatLabel || `${scanResult.seatRow}${scanResult.seatNumber}`).toLowerCase();
                                                                if (label.includes('left')) return 'Left Side';
                                                                if (label.includes('right')) return 'Right Side';
                                                                return '—';
                                                            })()}
                                                        </span>
                                                    </div>
                                                    <div className="result-field">
                                                        <span className="field-label">Type</span>
                                                        <span className="field-value">{scanResult.seatType}</span>
                                                    </div>
                                                    <div className="result-field">
                                                        <span className="field-label">Status</span>
                                                        <span className={`field-value status-value ${scanResult.isFree ? 'free' : 'not-free'}`}>
                                                            {scanResult.isFree ? '✅ Free (First Scan)' : '❌ Already Scanned'}
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Attendee Info */}
                                            {(scanResult.attendeeFirstName || scanResult.attendeeLastName || scanResult.attendeePhone) && (
                                                <div className="result-section">
                                                    <h4><FiUser size={16} /> Attendee Details</h4>
                                                    <div className="result-grid">
                                                        {(scanResult.attendeeFirstName || scanResult.attendeeLastName) && (
                                                            <div className="result-field">
                                                                <span className="field-label"><FiUser size={12} /> Name</span>
                                                                <span className="field-value">{scanResult.attendeeFirstName} {scanResult.attendeeLastName}</span>
                                                            </div>
                                                        )}
                                                        {scanResult.attendeePhone && (
                                                            <div className="result-field">
                                                                <span className="field-label"><FiPhone size={12} /> Phone</span>
                                                                <span className="field-value">{scanResult.attendeePhone}</span>
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            )}

                                            {/* Payer Info */}
                                            <div className="result-section">
                                                <h4><FiMail size={16} /> Paid By</h4>
                                                <div className="result-grid">
                                                    <div className="result-field">
                                                        <span className="field-label"><FiUser size={12} /> Name</span>
                                                        <span className="field-value">{scanResult.userName}</span>
                                                    </div>
                                                    {scanResult.userEmail && (
                                                        <div className="result-field">
                                                            <span className="field-label"><FiMail size={12} /> Email</span>
                                                            <span className="field-value">{scanResult.userEmail}</span>
                                                        </div>
                                                    )}
                                                    {scanResult.userPhone && (
                                                        <div className="result-field">
                                                            <span className="field-label"><FiPhone size={12} /> Phone</span>
                                                            <span className="field-value">{scanResult.userPhone}</span>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        </div>

                                        <motion.button
                                            className="scan-next-btn"
                                            onClick={() => { resetScan(); startScanner(); }}
                                            whileHover={{ scale: 1.03 }}
                                            whileTap={{ scale: 0.97 }}
                                        >
                                            <FiCamera /> Scan Next Ticket
                                        </motion.button>
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </div>

                        {/* Scan History */}
                        {scanHistory.length > 0 && (
                            <div className="scan-history">
                                <h3>Recent Scans</h3>
                                <div className="history-list">
                                    {scanHistory.map((item, index) => (
                                        <div key={index} className={`history-item ${item.isFree ? 'valid' : 'invalid'}`}>
                                            <span className="history-seat">
                                                {item.seatLabel || `${item.seatRow}${item.seatNumber}`}
                                            </span>
                                            <span className="history-section">{item.section}</span>
                                            <span className="history-name">{(item.attendeeFirstName || item.attendeeLastName) ? `${item.attendeeFirstName || ''} ${item.attendeeLastName || ''}`.trim() : item.userName}</span>
                                            <span className={`history-status ${item.isFree ? 'free' : 'not-free'}`}>
                                                {item.isFree ? '✅' : '❌'}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                </motion.div>
            </div>
        </ProtectedRoute>
    );
};

export default QRScannerPage;
