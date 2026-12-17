'use client';

import React, { useRef, useState } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';
import { FiUploadCloud, FiX, FiCheckCircle, FiAlertCircle, FiImage, FiArrowLeft } from 'react-icons/fi';
import api from '@/services/api';
import { toast } from 'react-toastify';
import { useLanguage } from '@/contexts/LanguageContext';
import { compressImageFile, ImageTooLargeError, RECEIPT_COMPRESSION } from '@/utils/imageCompression';
import '@/components/RegisterForm.css'; // For the generic auth layout
import '@/components/Booking component/UploadReceiptModal.css'; // For the upload specific parts
import './UploadReceiptPage.css';

const UploadReceiptPage = () => {
    const router = useRouter();
    const params = useParams();
    const { t, isRTL } = useLanguage();
    const bookingId = params.id as string;

    const [file, setFile] = useState<File | null>(null);
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);
    const [isUploading, setIsUploading] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files[0]) {
            const selectedFile = e.target.files[0];

            // Basic validation
            if (!selectedFile.type.startsWith('image/')) {
                toast.error(t('receipt.error_invalid_type') || 'Please select an image file');
                return;
            }

            setFile(selectedFile);

            // Create preview
            const reader = new FileReader();
            reader.onloadend = () => {
                setPreviewUrl(reader.result as string);
            };
            reader.readAsDataURL(selectedFile);
        }
    };

    const handleUpload = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!file || !previewUrl) {
            toast.error(t('receipt.error_no_file') || 'Please select a receipt image first');
            return;
        }

        try {
            setIsUploading(true);

            // Compress image before uploading to avoid 413 Payload Too Large
            const compressedBase64 = await compressImageFile(file, RECEIPT_COMPRESSION);

            const response = await api.post(`/booking/${bookingId}/receipt`, {
                receiptBase64: compressedBase64
            });

            if (response.data?.success) {
                toast.success(t('receipt.success'));
                setTimeout(() => {
                    router.push('/bookings');
                }, 2000);
            } else {
                toast.error(t('receipt.error') || response.data?.message || 'Failed to upload receipt');
            }
        } catch (error: any) {
            console.error('Error uploading receipt:', error);
            toast.error(error instanceof ImageTooLargeError
                ? t('receipt.error_too_large')
                : error.response?.data?.message || t('receipt.error'));
        } finally {
            setIsUploading(false);
        }
    };

    const resetSelection = (e: React.MouseEvent) => {
        e.preventDefault();
        setFile(null);
        setPreviewUrl(null);
        if (fileInputRef.current) {
            fileInputRef.current.value = '';
        }
    };

    return (
        <div className="login-container upload-page-container">
            <div className="background-shapes">
                <div className="shape shape-1"></div>
                <div className="shape shape-2"></div>
                <div className="shape shape-3"></div>
            </div>

            <div className="login-card upload-receipt-card" style={{ maxWidth: '600px', width: '90%' }}>
                <div className="card-decoration"></div>

                <button
                    className="back-btn"
                    onClick={() => router.back()}
                    disabled={isUploading}
                    style={{ background: 'transparent', border: 'none', color: '#a78bfa', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '5px', padding: '10px 0', fontSize: '0.95rem', marginBottom: '10px', flexDirection: isRTL ? 'row-reverse' : 'row' }}
                >
                    <FiArrowLeft style={{ transform: isRTL ? 'rotate(180deg)' : 'none' }} /> {t('gen.back')}
                </button>

                <div className="upload-header">
                    <div className="upload-icon-wrapper" style={{ margin: '0 auto 1rem', background: 'rgba(54, 158, 255, 0.15)', color: '#369eff' }}>
                        <FiUploadCloud size={32} />
                    </div>
                    <h1 className="login-title" style={{ fontSize: '1.8rem', marginBottom: '0.5rem' }}>{t('receipt.title')}</h1>
                    <p className="upload-subtitle" style={{ textAlign: 'center', marginBottom: '1.5rem', color: '#9ca3af' }}>{t('receipt.subtitle')}</p>
                </div>

                <div className="warning-box" style={{ background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.3)', borderRadius: '12px', padding: '1rem', marginBottom: '1.5rem', display: 'flex', gap: '1rem', alignItems: 'flex-start', flexDirection: isRTL ? 'row-reverse' : 'row' }}>
                    <FiAlertCircle className="warning-icon" style={{ color: '#f59e0b', fontSize: '1.5rem', marginTop: '0.2rem' }} />
                    <div className="warning-text" style={{ textAlign: isRTL ? 'right' : 'left' }}>
                        <strong style={{ color: '#fbbf24', display: 'block', marginBottom: '0.3rem' }}>{t('receipt.important')}</strong>
                        <p style={{ color: '#e5e7eb', fontSize: '0.9rem', marginBottom: '0.5rem', lineHeight: '1.4' }}>{t('receipt.warning')}</p>
                    </div>
                </div>

                <form onSubmit={handleUpload}>
                    <input
                        type="file"
                        accept="image/*"
                        ref={fileInputRef}
                        style={{ display: 'none' }}
                        onChange={handleFileChange}
                    />

                    {!previewUrl ? (
                        <div
                            className="upload-dropzone"
                            onClick={() => fileInputRef.current?.click()}
                            style={{ border: '2px dashed rgba(54, 158, 255, 0.4)', borderRadius: '12px', padding: '2.5rem 2rem', textAlign: 'center', cursor: 'pointer', background: 'rgba(255, 255, 255, 0.02)', marginBottom: '1.5rem', transition: 'all 0.2s' }}
                        >
                            <FiImage size={48} className="dropzone-icon" style={{ color: '#6b7280', marginBottom: '1rem' }} />
                            <h3 style={{ color: '#e5e7eb', marginBottom: '0.5rem', fontSize: '1.1rem' }}>{t('receipt.browse')}</h3>
                            <p style={{ color: '#9ca3af', margin: 0, fontSize: '0.85rem' }}>{t('receipt.formats')}</p>
                        </div>
                    ) : (
                        <div className="preview-container" style={{ background: 'rgba(0, 0, 0, 0.2)', borderRadius: '12px', padding: '1rem', marginBottom: '1.5rem' }}>
                            <div className="image-preview-wrapper" style={{ position: 'relative', width: '100%', height: '250px', borderRadius: '8px', overflow: 'hidden', marginBottom: '1rem', background: '#000' }}>
                                <img src={previewUrl} alt="Receipt Preview" className="receipt-preview-img" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                                <button
                                    className="remove-image-btn"
                                    onClick={resetSelection}
                                    disabled={isUploading}
                                    title={t('receipt.remove')}
                                    style={{ position: 'absolute', top: '8px', right: isRTL ? 'auto' : '8px', left: isRTL ? '8px' : 'auto', background: 'rgba(239, 68, 68, 0.9)', color: 'white', border: 'none', width: '32px', height: '32px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
                                >
                                    <FiX />
                                </button>
                            </div>
                            <div className="file-info" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#d1d5db', fontSize: '0.9rem' }}>
                                <FiCheckCircle color="#10b981" />
                                <span>{file?.name}</span>
                            </div>
                        </div>
                    )}

                    <div style={{ display: 'flex', gap: '1rem', marginTop: '1rem' }}>
                        <button
                            type="button"
                            className="btn-primary"
                            onClick={() => router.back()}
                            disabled={isUploading}
                            style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.15)', color: '#9ca3af', flex: 1 }}
                        >
                            {t('gen.cancel')}
                        </button>
                        <button
                            type="submit"
                            className="btn-primary"
                            disabled={!file || isUploading}
                            style={{ flex: 1 }}
                        >
                            {isUploading ? (
                                <>
                                    <span className="form-loader"></span>
                                    {t('gen.uploading')}
                                </>
                            ) : (
                                t('receipt.submit')
                            )}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default UploadReceiptPage;
