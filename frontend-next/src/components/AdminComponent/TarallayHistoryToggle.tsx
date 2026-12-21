'use client';
import React, { useState } from 'react';
import { FiStar } from 'react-icons/fi';
import { toast } from 'react-toastify';
import api from '@/services/api';
import { useLanguage } from '@/contexts/LanguageContext';
import './TarallayHistoryToggle.css';

interface TarallayHistoryToggleProps {
  eventId: string;
  isInHistory: boolean;
  onChange: (eventId: string, isInHistory: boolean) => void;
}

/** Admin button that adds an event to the theater team's history on the homepage, or removes it. */
const TarallayHistoryToggle: React.FC<TarallayHistoryToggleProps> = ({ eventId, isInHistory, onChange }) => {
  const { t } = useLanguage();
  const [saving, setSaving] = useState(false);

  const toggle = async () => {
    const next = !isInHistory;
    setSaving(true);
    try {
      await api.put(`/event/${eventId}/tarallay-history`, { tarallayHistory: next });
      onChange(eventId, next);
      toast.success(t(next ? 'admin.tarallay.added' : 'admin.tarallay.removed'));
    } catch (error) {
      console.error('Error changing the Tarallay history:', error);
      toast.error(t('admin.tarallay.failed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <button
      type="button"
      className={isInHistory ? 'tarallay-toggle tarallay-toggle--on' : 'tarallay-toggle'}
      onClick={toggle}
      disabled={saving}
    >
      <FiStar aria-hidden="true" />
      <span>{t(isInHistory ? 'admin.tarallay.remove' : 'admin.tarallay.add')}</span>
    </button>
  );
};

export default TarallayHistoryToggle;
