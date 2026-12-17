"use client";
import React, { useState, useEffect, useRef } from 'react';
import { useTicketScanner, type ScanSection } from '../useTicketScanner';
import { useParams, useRouter } from 'next/navigation';
import api from '@/services/api';
import { ProtectedRoute } from '@/auth/ProtectedRoute';
import {
    FiArrowLeft, FiCamera, FiCheckCircle, FiXCircle,
    FiUser, FiPhone, FiMail, FiGrid, FiAlertTriangle,
    FiRefreshCw, FiLoader
} from 'react-icons/fi';
import '../scanner.css';

interface ScanResult {
    ticket: any;
    // Omitted by the server for scanner accounts
    userEmail?: string;
    userPhone?: string;
    userName: string;
    seatRow: string;
    seatNumber: number;
    section: string;
    attendeeFirstName?: string;
    attendeeLastName?: string;
    attendeePhone: string;
    seatLabel?: string;
    isFree: boolean;
    message: string;
    eventId: string;
    eventTitle: string;
    eventDate: string;
    eventLocation: string;
    startTime: string;
    endTime: string;
}

const scannerQrbox = (viewfinderWidth: number, viewfinderHeight: number) => {
    const qrboxSize = Math.floor(Math.min(viewfinderWidth, viewfinderHeight) * 0.7);
    return { width: qrboxSize, height: qrboxSize };
};

interface ScanStats {
    total: number;
    scanned: number;
    remaining: number;
    percentage: number;
}

const ScannerEventPage = () => {
    const params = useParams();
    const eventId = params.eventId as string;
    const router = useRouter();
    const [scanSection, setScanSection] = useState<ScanSection>('main');
    const [stats, setStats] = useState<ScanStats | null>(null);
    const [eventTitle, setEventTitle] = useState('');
    const [scanHistory, setScanHistory] = useState<ScanResult[]>([]);
    const {
        isScanning, isVerifying, scanResult, scanError, canRetry,
        startScanner, stopScanner, retryScan, resetScan,
    } = useTicketScanner<ScanResult>({
        elementId: 'scanner-qr-element',
        eventId,
        section: scanSection,
        qrbox: scannerQrbox,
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
        } catch (err) {
            console.error('Error fetching event:', err);
        }
    };

    return (
        <ProtectedRoute requiredRole="Scanner">
            <div className="scanner-dashboard">
                <div className="scanner-dash-bg"></div>

                <div className="scanner-dash-container">
                    {/* Compact App Header */}
                    <div className="scanner-dash-header-compact">
                        <div className="scanner-header-main" onClick={() => router.push('/scanner')} style={{ cursor: 'pointer' }}>
                            <div className="scanner-back-btn">
                                <FiArrowLeft size={20} />
                            </div>
                            <div className="scanner-user-info">
                                <h1 className="truncate-title">{eventTitle || 'Scanning...'}</h1>
                                <span className="scanner-role-badge">Event Scanner</span>
                            </div>
                        </div>
                    </div>

                    {/* Stats HUD - Mobile Optimized */}
                    {stats && (
                        <div className="scanner-stats-hud">
                            <div className="stat-hud-item">
                                <span className="stat-hud-val">{stats.scanned}</span>
                                <span className="stat-hud-lbl">Scanned</span>
                            </div>
                            <div className="stat-hud-divider"></div>
                            <div className="stat-hud-item">
                                <span className="stat-hud-val">{stats.remaining}</span>
                                <span className="stat-hud-lbl">Left</span>
                            </div>
                            <div className="stat-hud-divider"></div>
                            <div className="stat-hud-item">
                                <span className="stat-hud-val">{stats.percentage}%</span>
                                <span className="stat-hud-lbl">Done</span>
                            </div>
                        </div>
                    )}

                    <div className="scan-section-picker" role="group" aria-label="Scanning entrance">
                        <button type="button" aria-pressed={scanSection === 'main'} disabled={isScanning || isVerifying} onClick={() => { setScanSection('main'); resetScan(); }}>Main Floor</button>
                        <button type="button" aria-pressed={scanSection === 'balcony'} disabled={isScanning || isVerifying} onClick={() => { setScanSection('balcony'); resetScan(); }}>Balcony</button>
                    </div>
                    <div className="scanner-body">
                        <div className="scanner-area">
                            {!isScanning && !isVerifying && !scanResult && !scanError && (
                                <button
                                    className="start-scan-btn"
                                    onClick={startScanner}
                                >
                                    <FiCamera size={48} />
                                    <span>Tap to Open Camera</span>
                                    <small>Point the camera at a ticket QR code</small>
                                </button>
                            )}

                            {isScanning && (
                                <div className="scanner-active">
                                    <div id="scanner-qr-element"></div>
                                    <button
                                        className="stop-scan-btn"
                                        onClick={stopScanner}
                                    >
                                        Stop Scanning
                                    </button>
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
                                        <button className="retry-scan-btn" onClick={retryScan}>
                                            <FiRefreshCw /> Retry this ticket
                                        </button>
                                    )}
                                    <button
                                        className="retry-scan-btn"
                                        onClick={() => { resetScan(); startScanner(); }}
                                    >
                                        {canRetry ? <><FiCamera /> Scan another ticket</> : <><FiRefreshCw /> Try Again</>}
                                    </button>
                                </div>
                            )}

                            {scanResult && (
                                <div className={`scan-result ${scanResult.isFree ? 'valid' : 'invalid'}`}>
                                    <div className="result-icon">
                                        {scanResult.isFree ? (
                                            <FiCheckCircle size={64} className="icon-valid" />
                                        ) : (
                                            <FiXCircle size={64} className="icon-invalid" />
                                        )}
                                    </div>

                                    <p className="result-message">{scanResult.message}</p>

                                    <div className="result-details">
                                        <div className="result-section">
                                            <h4><FiGrid size={16} /> Event Details</h4>
                                            <div className="result-grid">
                                                <div className="result-field" style={{ gridColumn: '1 / -1' }}>
                                                    <span className="field-label">Title</span>
                                                    <span className="field-value" style={{ fontWeight: 'bold' }}>{scanResult.eventTitle || eventTitle}</span>
                                                </div>
                                                {scanResult.eventLocation && (
                                                    <div className="result-field">
                                                        <span className="field-label">Location</span>
                                                        <span className="field-value">{scanResult.eventLocation}</span>
                                                    </div>
                                                )}
                                                {scanResult.eventDate && (
                                                    <div className="result-field">
                                                        <span className="field-label">Date</span>
                                                        <span className="field-value">{new Date(scanResult.eventDate).toLocaleDateString('en-US', { timeZone: 'Africa/Cairo', year: 'numeric', month: 'short', day: 'numeric' })}</span>
                                                    </div>
                                                )}
                                                {scanResult.startTime && (
                                                    <div className="result-field" style={{ gridColumn: '1 / -1' }}>
                                                        <span className="field-label">Time</span>
                                                        <span className="field-value">{scanResult.startTime} {scanResult.endTime ? `- ${scanResult.endTime}` : ''}</span>
                                                    </div>
                                                )}
                                            </div>
                                        </div>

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
                                                    <span className="field-label">Status</span>
                                                    <span className={`field-value status-value ${scanResult.isFree ? 'free' : 'not-free'}`}>
                                                        {scanResult.isFree ? '✅ First Scan' : '❌ Already Scanned'}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>

                                        {(scanResult.attendeeFirstName || scanResult.attendeeLastName || scanResult.attendeePhone) && (
                                            <div className="result-section">
                                                <h4><FiUser size={16} /> Attendee</h4>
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

                                    <button
                                        className="scan-next-btn"
                                        onClick={() => { resetScan(); startScanner(); }}
                                    >
                                        <FiCamera /> Scan Next Ticket
                                    </button>
                                </div>
                            )}
                        </div>

                        {/* Scan History */}
                        {scanHistory.length > 0 && (
                            <div className="scan-history">
                                <h3>Recent Scans</h3>
                                <div className="history-list">
                                    {scanHistory.map((item, index) => (
                                        <div key={index} className={`history-item ${item.isFree ? 'valid' : 'invalid'}`}>
                                            <span className="history-seat">{item.seatLabel || `${item.seatRow}${item.seatNumber}`}</span>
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
                </div>
            </div>
        </ProtectedRoute>
    );
};

export default ScannerEventPage;
