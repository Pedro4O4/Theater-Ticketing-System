import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    put: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
}));

vi.mock('@/services/api', () => ({ default: { put: mocks.put } }));
vi.mock('react-toastify', () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock('@/contexts/LanguageContext', () => ({
    useLanguage: () => ({ t: (key: string) => key }),
}));

import TarallayHistoryToggle from './TarallayHistoryToggle';

describe('TarallayHistoryToggle', () => {
    beforeEach(() => {
        mocks.put.mockReset();
        mocks.success.mockReset();
        mocks.error.mockReset();
    });

    it('adds an event to the history and reports the new state', async () => {
        mocks.put.mockResolvedValue({ data: { _id: 'e1', tarallayHistory: true } });
        const onChange = vi.fn();
        render(<TarallayHistoryToggle eventId="e1" isInHistory={false} onChange={onChange} />);

        fireEvent.click(screen.getByRole('button', { name: 'admin.tarallay.add' }));

        await waitFor(() => expect(onChange).toHaveBeenCalledWith('e1', true));
        expect(mocks.put).toHaveBeenCalledWith('/event/e1/tarallay-history', { tarallayHistory: true });
        expect(mocks.success).toHaveBeenCalledWith('admin.tarallay.added');
    });

    it('removes an event that is already in the history', async () => {
        mocks.put.mockResolvedValue({ data: { _id: 'e1', tarallayHistory: false } });
        const onChange = vi.fn();
        render(<TarallayHistoryToggle eventId="e1" isInHistory onChange={onChange} />);

        fireEvent.click(screen.getByRole('button', { name: 'admin.tarallay.remove' }));

        await waitFor(() => expect(onChange).toHaveBeenCalledWith('e1', false));
        expect(mocks.put).toHaveBeenCalledWith('/event/e1/tarallay-history', { tarallayHistory: false });
        expect(mocks.success).toHaveBeenCalledWith('admin.tarallay.removed');
    });

    it('keeps the old state and shows an error when the request fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => { });
        mocks.put.mockRejectedValue(new Error('403'));
        const onChange = vi.fn();
        render(<TarallayHistoryToggle eventId="e1" isInHistory={false} onChange={onChange} />);

        fireEvent.click(screen.getByRole('button', { name: 'admin.tarallay.add' }));

        await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('admin.tarallay.failed'));
        expect(onChange).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'admin.tarallay.add' })).not.toBeDisabled();
    });
});
