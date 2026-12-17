import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../Theater/TheaterDesigner', () => ({
    default: ({ onSeatClick, onRowClick, unavailableSeatKeys }: {
        onSeatClick: (section: string, row: string, seatNumber: number) => void;
        onRowClick: (section: string, row: string, seatsPerRow: number) => void;
        unavailableSeatKeys: ReadonlySet<string>;
    }) => (
        <div>
            <output data-testid="unavailable">{JSON.stringify([...unavailableSeatKeys])}</output>
            {[1, 2, 3].map(seat => (
                <button key={seat} type="button" onClick={() => onSeatClick('main', 'A', seat)}>seat {seat}</button>
            ))}
            <button type="button" onClick={() => onRowClick('main', 'A', 3)}>row A</button>
        </div>
    ),
}));

import EventSeatConfigurator from './EventSeatConfigurator';

const theaterLayout = {
    stage: { position: 'top' as const, width: 80, height: 15 },
    mainFloor: { rows: 1, seatsPerRow: 3, rowLabels: ['A'] },
    hasBalcony: false,
};
const seat = (seatNumber: number) => ({ section: 'main', row: 'A', seatNumber });
const taken = [seat(2)];
const reserved = [seat(1)];
const config = [{ ...seat(1), seatType: 'premium' }];

const renderConfigurator = (canReserve = true) => {
    const onSave = vi.fn();
    render(
        <EventSeatConfigurator
            theaterLayout={theaterLayout}
            initialSeatConfig={config}
            initialPreBookedSeats={reserved}
            takenSeats={taken}
            canReserve={canReserve}
            onSave={onSave}
            onCancel={vi.fn()}
        />,
    );
    return onSave;
};

describe('EventSeatConfigurator reservations', () => {
    it('passes taken seats to the map as unavailable', () => {
        renderConfigurator();
        expect(screen.getByTestId('unavailable')).toHaveTextContent('["main-A-2"]');
    });

    it('does not paint or reserve a taken seat, including through a row click', async () => {
        const onSave = renderConfigurator();
        await userEvent.click(screen.getByRole('button', { name: 'Booked' }));
        await userEvent.click(screen.getByRole('button', { name: 'seat 2' }));
        await userEvent.click(screen.getByRole('button', { name: 'row A' }));
        await userEvent.click(screen.getByRole('button', { name: /save configuration/i }));

        const [savedConfig, , savedReserved] = onSave.mock.calls[0];
        expect(savedReserved).toEqual([seat(1), seat(3)]);
        expect(savedConfig).toEqual(config);
    });

    it('returns an empty list after the last reservation is removed and keeps the seat type', async () => {
        const onSave = renderConfigurator();
        await userEvent.click(screen.getByRole('button', { name: 'Booked' }));
        await userEvent.click(screen.getByRole('button', { name: 'seat 1' }));
        await userEvent.click(screen.getByRole('button', { name: /save configuration/i }));

        expect(onSave).toHaveBeenCalledWith(config, expect.any(Array), []);
    });

    it('hides the reservation tool while the stored reservations are unknown', () => {
        renderConfigurator(false);
        expect(screen.queryByRole('button', { name: 'Booked' })).not.toBeInTheDocument();
        expect(screen.getByText(/could not be loaded/i)).toBeInTheDocument();
    });
});
