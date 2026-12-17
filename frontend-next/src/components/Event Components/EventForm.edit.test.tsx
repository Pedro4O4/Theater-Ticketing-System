import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
const authMocks = vi.hoisted(() => ({ role: 'Organizer' }));

vi.mock('next/navigation', () => ({
    useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@/auth/AuthContext', () => ({
    useAuth: () => ({ user: { _id: 'organizer-1', role: authMocks.role } }),
}));

vi.mock('@/services/api', () => ({
    default: apiMocks,
}));

vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock('./EventSeatConfigurator', () => ({
    default: ({ initialPreBookedSeats, takenSeats, canReserve, onSave }: {
        initialPreBookedSeats: unknown;
        takenSeats: unknown;
        canReserve: boolean;
        onSave: (config: unknown[], pricing: unknown[], preBookedSeats: unknown[]) => void;
    }) => (
        <div>
            <output data-testid="reserved">{JSON.stringify(initialPreBookedSeats)}</output>
            <output data-testid="taken">{JSON.stringify(takenSeats)}</output>
            <output data-testid="can-reserve">{String(canReserve)}</output>
            <button type="button" onClick={() => onSave([], [{ seatType: 'standard', price: 100 }], [])}>
                save without reservations
            </button>
        </div>
    ),
}));

import type { Event } from '@/types/event';
import EventForm from './EventForm';
import { getChangedReapprovalFields, type ReapprovalValues } from './eventReapproval';

const reservedSeat = { section: 'main', row: 'A', seatNumber: 1 };
const takenSeat = { section: 'main', row: 'A', seatNumber: 2 };

const seatedEvent = {
    title: 'Hamlet',
    description: 'A play',
    date: '2027-02-20T00:00:00.000Z',
    cancellationDeadline: '2027-02-19T00:00:00.000Z',
    startTime: '18:00',
    endTime: '20:00',
    location: 'Cairo',
    totalTickets: 25,
    ticketPrice: 0,
    hasTheaterSeating: true,
    theater: 'theater-1',
    seatPricing: [{ seatType: 'standard', price: 100 }],
    status: 'approved',
    organizer: 'organizer-1',
} as Partial<Event>;

const mockLoads = (reservations: 'ok' | 'fail') => {
    apiMocks.get.mockImplementation(async (url: string) => {
        if (url === '/event/event-1/reserved-seats') {
            if (reservations === 'fail') throw new Error('offline');
            return { data: { success: true, data: { reserved: [reservedSeat], taken: [takenSeat] } } };
        }
        if (url.startsWith('/theater?')) {
            return { data: { success: true, data: [
                { _id: 'theater-1', name: 'One', totalSeats: 25 },
                { _id: 'theater-2', name: 'Two', totalSeats: 30 },
            ] } };
        }
        return { data: { success: true, data: { layout: { mainFloor: { rows: 5, seatsPerRow: 5 } } } } };
    });
};

const renderEdit = () => render(<EventForm initialData={seatedEvent} isEdit eventId="event-1" />);
const submit = () => fireEvent.submit(document.querySelector('form.event-form')!);
const waitForSeats = () => waitFor(() => {
    expect(screen.getByRole('button', { name: /Configure Layout/ })).toBeEnabled();
});

describe('EventForm editing', () => {
    beforeEach(() => {
        authMocks.role = 'Organizer';
        apiMocks.get.mockReset();
        apiMocks.put.mockReset();
        apiMocks.put.mockResolvedValue({ data: { success: true } });
    });

    it('loads reserved and taken seats and hands them to the configurator', async () => {
        mockLoads('ok');
        renderEdit();
        await waitForSeats();

        await userEvent.click(screen.getByRole('button', { name: /Configure Layout/ }));
        expect(screen.getByTestId('reserved')).toHaveTextContent(JSON.stringify([reservedSeat]));
        expect(screen.getByTestId('taken')).toHaveTextContent(JSON.stringify([takenSeat]));
        expect(screen.getByTestId('can-reserve')).toHaveTextContent('true');
    });

    it('sends an empty reservation list after every seat is un-reserved', async () => {
        mockLoads('ok');
        renderEdit();
        await waitForSeats();

        await userEvent.click(screen.getByRole('button', { name: /Configure Layout/ }));
        await userEvent.click(screen.getByRole('button', { name: 'save without reservations' }));
        submit();

        await waitFor(() => expect(apiMocks.put).toHaveBeenCalledTimes(1));
        expect(apiMocks.put.mock.calls[0][1].preBookedSeats).toEqual([]);
    });

    it('leaves reservations out of the request when they could not be loaded', async () => {
        mockLoads('fail');
        renderEdit();
        await screen.findByText(/reserved seats could not be loaded/i);
        await waitFor(() => expect(screen.getByRole('button', { name: /Configure Layout/ })).toBeEnabled());

        submit();

        await waitFor(() => expect(apiMocks.put).toHaveBeenCalledTimes(1));
        expect(apiMocks.put.mock.calls[0][1]).not.toHaveProperty('preBookedSeats');
    });

    it('keeps the theater while buyers hold or own seats in it', async () => {
        mockLoads('ok');
        renderEdit();
        await waitForSeats();
        await screen.findByRole('option', { name: /Two/ });

        fireEvent.change(screen.getByLabelText('Select Theater*'), { target: { value: 'theater-2' } });

        expect(screen.getByLabelText('Select Theater*')).toHaveValue('theater-1');
        expect(screen.getByText(/theater cannot be changed/i)).toBeInTheDocument();
    });

    it('saves an unrelated edit without a warning and without re-approval fields', async () => {
        mockLoads('ok');
        renderEdit();
        await waitForSeats();

        fireEvent.change(screen.getByLabelText('End Time*'), { target: { value: '21:00' } });
        submit();

        await waitFor(() => expect(apiMocks.put).toHaveBeenCalledTimes(1));
        const body = apiMocks.put.mock.calls[0][1];
        expect(body.endTime).toBe('21:00');
        for (const field of ['title', 'description', 'date', 'startTime', 'location', 'ticketPrice', 'seatPricing', 'theater']) {
            expect(body).not.toHaveProperty(field);
        }
    });

    it('asks an organizer to confirm before an approved event goes back for approval', async () => {
        mockLoads('ok');
        renderEdit();
        await waitForSeats();

        fireEvent.change(screen.getByLabelText('Event Title*'), { target: { value: 'Macbeth' } });
        submit();

        expect(await screen.findByText('Send this event for re-approval?')).toBeInTheDocument();
        expect(apiMocks.put).not.toHaveBeenCalled();

        await userEvent.click(screen.getByRole('button', { name: 'Save and send for approval' }));
        await waitFor(() => expect(apiMocks.put).toHaveBeenCalledTimes(1));
        expect(apiMocks.put.mock.calls[0][1].title).toBe('Macbeth');
    });

    it('does not ask an admin to confirm', async () => {
        authMocks.role = 'System Admin';
        mockLoads('ok');
        renderEdit();
        await waitForSeats();

        fireEvent.change(screen.getByLabelText('Event Title*'), { target: { value: 'Macbeth' } });
        submit();

        await waitFor(() => expect(apiMocks.put).toHaveBeenCalledTimes(1));
        expect(screen.queryByText('Send this event for re-approval?')).not.toBeInTheDocument();
    });

    it('shows the server message when a save conflicts', async () => {
        mockLoads('ok');
        apiMocks.put.mockRejectedValue({ response: { status: 409, data: { message: 'Seat A1 was just booked' } } });
        renderEdit();
        await waitForSeats();

        fireEvent.change(screen.getByLabelText('End Time*'), { target: { value: '21:00' } });
        submit();

        expect(await screen.findByText(/Seat A1 was just booked/)).toBeInTheDocument();
    });
});

describe('getChangedReapprovalFields', () => {
    const base: ReapprovalValues = {
        title: 'Hamlet', description: 'A play', date: '2027-02-20', startTime: '18:00', location: 'Cairo',
        ticketPrice: 0, hasTheaterSeating: true, theaterId: 't1', seatPricing: { standard: 100 },
    };

    it('treats a missing category price and a zero price as equal', () => {
        expect(getChangedReapprovalFields(base, { ...base, seatPricing: { standard: 100, vip: 0 } })).toEqual([]);
    });

    it('reports price and theater changes', () => {
        expect(getChangedReapprovalFields(base, { ...base, seatPricing: { standard: 150 } })).toEqual(['seatPricing']);
        expect(getChangedReapprovalFields(base, { ...base, theaterId: 't2' })).toEqual(['seatPricing', 'theater']);
        const general = { ...base, hasTheaterSeating: false, theaterId: '', ticketPrice: 50, seatPricing: {} };
        expect(getChangedReapprovalFields(general, { ...general, ticketPrice: 80 })).toEqual(['ticketPrice']);
    });
});
