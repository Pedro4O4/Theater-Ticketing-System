import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/contexts/LanguageContext', () => ({
    useLanguage: () => ({ t: (key: string) => key, isRTL: false }),
}));

import CancelSeatsModal from './CancelSeatsModal';
import RequestCancellationModal from './RequestCancellationModal';

const seats = [
    { row: 'A', seatNumber: 1, section: 'main', seatLabel: 'A1', price: 100 },
    { row: 'A', seatNumber: 2, section: 'main', seatLabel: 'A2', price: 100 },
];

describe('CancelSeatsModal', () => {
    it('starts with no seats selected each time it is opened', async () => {
        const actor = userEvent.setup();
        const onConfirm = vi.fn();
        const modal = (isOpen: boolean) => (
            <CancelSeatsModal
                isOpen={isOpen}
                onClose={() => { }}
                onConfirm={onConfirm}
                seats={seats}
                bookingType="pending"
            />
        );
        const { rerender, container } = render(modal(true));

        await actor.click(screen.getByText('A1'));
        expect(container.querySelectorAll('.csm-seat-item.selected')).toHaveLength(1);

        rerender(modal(false));
        rerender(modal(true));

        expect(container.querySelectorAll('.csm-seat-item.selected')).toHaveLength(0);
        expect(container.querySelector('.csm-confirm-btn')).toBeDisabled();
    });

    it('reports a full cancellation only when every current seat is selected', async () => {
        const actor = userEvent.setup();
        const onConfirm = vi.fn();
        const { container } = render(
            <CancelSeatsModal isOpen onClose={() => { }} onConfirm={onConfirm} seats={seats} bookingType="pending" />,
        );

        await actor.click(screen.getByText('A1'));
        await actor.click(container.querySelector('.csm-confirm-btn')!);
        expect(onConfirm).toHaveBeenLastCalledWith(['main-A-1'], false);

        await actor.click(screen.getByText('A2'));
        await actor.click(container.querySelector('.csm-confirm-btn')!);
        expect(onConfirm).toHaveBeenLastCalledWith(['main-A-1', 'main-A-2'], true);
    });
});

describe('RequestCancellationModal', () => {
    it('requests cancellation of a whole general-admission booking without picking seats', async () => {
        const actor = userEvent.setup();
        const onConfirm = vi.fn();
        const { container } = render(
            <RequestCancellationModal isOpen wholeBooking onClose={() => { }} onConfirm={onConfirm} seats={[]} />,
        );

        expect(screen.getByText('modal.requestCancel.descWholeBooking')).toBeInTheDocument();
        const submit = screen.getByRole('button', { name: /modal\.requestCancel\.submit/ });
        expect(submit).toBeEnabled();
        expect(container.querySelector('.csm-select-all')).toBeNull();

        await actor.click(submit);
        expect(onConfirm).toHaveBeenCalledWith([], true, '');
    });
});
