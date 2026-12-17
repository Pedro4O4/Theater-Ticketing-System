import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    event: null as Record<string, unknown> | null,
}));

vi.mock('@/services/api', () => ({ default: { get: mocks.get, post: mocks.post, delete: mocks.delete } }));
vi.mock('next/navigation', () => ({
    useParams: () => ({ eventId: 'event-1' }),
    useRouter: () => ({ push: mocks.push, replace: mocks.replace, back: mocks.back }),
}));
vi.mock('@/auth/ProtectedRoute', () => ({ ProtectedRoute: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/contexts/LanguageContext', () => ({
    useLanguage: () => ({ t: (key: string) => key, isRTL: false }),
}));
vi.mock('@/components/Booking component/SeatSelector', () => ({
    default: ({ onSeatsSelected, highlightedSeats = [], ...otherProps }: {
        onSeatsSelected?: (seats: unknown[], total: number) => void;
        highlightedSeats?: { row: string; seatNumber: number; section: string }[];
        previousSeats?: { row: string; seatNumber: number; section: string }[];
    }) => (
        <div data-testid="highlighted-seats" data-seats={JSON.stringify(highlightedSeats)} data-previous-prop={String('previousSeats' in otherProps)}>
        <button
            data-testid="seat-selector"
            onClick={() => onSeatsSelected?.([{
                _id: 'seat-1', row: 'A', seatNumber: 1, section: 'main',
                seatLabel: 'A1', seatType: 'standard', price: 100,
            }], 100)}
        >
            Select A1
        </button>
        {[[1, 2], [2]].map(numbers => (
            <button
                key={numbers.join('-')}
                onClick={() => onSeatsSelected?.(numbers.map(seatNumber => ({
                    row: 'A', seatNumber, section: 'main',
                    seatLabel: `A${seatNumber}`, seatType: 'standard', price: 100,
                })), numbers.length * 100)}
            >
                {`Choose seats ${numbers.join(' and ')}`}
            </button>
        ))}
        </div>
    ),
}));
vi.mock('@/components/Booking component/CancelSeatsModal', () => ({ default: () => null }));
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

import BookTicketPage from './page';

describe('new booking page integration', () => {
    beforeEach(() => {
        localStorage.clear();
        mocks.get.mockReset();
        mocks.post.mockReset();
        mocks.delete.mockReset();
        mocks.delete.mockResolvedValue({ data: { success: true } });
        mocks.push.mockReset();
        mocks.replace.mockReset();
        mocks.back.mockReset();
        mocks.event = {
            _id: 'event-1', title: 'Instant General Admission', description: 'Test event',
            date: '2030-01-01T20:00:00.000Z', location: 'Cairo', category: 'Music',
            ticketPrice: 150, remainingTickets: 10, totalTickets: 10,
            status: 'approved', hasTheaterSeating: false, requiresOrganizerApproval: false,
        };
        mocks.get.mockImplementation((url: string) => {
            if (url === '/event/event-1') {
                return Promise.resolve({
                    data: {
                        success: true,
                        data: mocks.event,
                    },
                });
            }
            return Promise.resolve({ data: { success: true, data: { seats: [] } } });
        });
        mocks.post.mockResolvedValue({ data: { success: true, data: { _id: 'booking-1', status: 'confirmed' } } });
    });

    it('redirects to an active unpaid booking using the existing bookings endpoint', async () => {
        localStorage.setItem('token', 'test-token');
        mocks.get.mockImplementation((url: string) => {
            if (url === '/booking/my-bookings?unpaidOnly=true') {
                return Promise.resolve({ data: { success: true, data: [
                    { _id: 'other-1', eventId: 'event-2', status: 'pending', pendingExpiresAt: '2030-01-01T20:00:00.000Z' },
                    { _id: 'paid-1', eventId: 'event-1', status: 'pending', isReceiptUploaded: true },
                    { _id: 'unpaid-1', eventId: 'event-1', pendingExpiresAt: '2030-01-01T20:00:00.000Z' },
                ] } });
            }
            return Promise.resolve({ data: { success: true, data: mocks.event } });
        });

        render(<BookTicketPage />);

        await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/bookings?payment=unpaid-1'));
        expect(mocks.get).toHaveBeenCalledWith('/booking/my-bookings?unpaidOnly=true');
    });

    it('allows booking this event when an unpaid booking belongs to another event', async () => {
        localStorage.setItem('token', 'test-token');
        mocks.get.mockImplementation((url: string) => Promise.resolve({ data: { success: true, data:
            url === '/booking/my-bookings?unpaidOnly=true'
                ? [{ _id: 'other-1', eventId: 'event-2', status: 'pending', pendingExpiresAt: '2030-01-01T20:00:00.000Z' }]
                : mocks.event,
        } }));

        render(<BookTicketPage />);

        expect(await screen.findByText('Instant General Admission')).toBeInTheDocument();
        expect(mocks.replace).not.toHaveBeenCalled();
    });

    it('shows only seats for the open event even if an older API returns seat history', async () => {
        localStorage.setItem('token', 'test-token');
        mocks.event = { ...mocks.event, hasTheaterSeating: true };
        const mySeats = [
            { row: 'A', seatNumber: 5, section: 'main' },
            { row: 'K', seatNumber: 2, section: 'balcony' },
        ];
        const previousSeats = [{ row: 'G', seatNumber: 9, section: 'main' }];
        mocks.get.mockImplementation((url: string) => {
            if (url === '/event/event-1') {
                return Promise.resolve({ data: { success: true, data: mocks.event } });
            }
            if (url === '/booking/my-bookings?unpaidOnly=true') {
                return Promise.resolve({ data: { success: true, data: [] } });
            }
            if (url === '/booking/event/event-1/my-seats') {
                return Promise.resolve({ data: { success: true, data: { currentSeats: mySeats, previousSeats } } });
            }
            return Promise.resolve({ data: { success: true, data: { seats: [] } } });
        });

        render(<BookTicketPage />);

        await waitFor(() => expect(screen.getByTestId('highlighted-seats'))
            .toHaveAttribute('data-seats', JSON.stringify(mySeats)));
        expect(screen.getByTestId('highlighted-seats'))
            .toHaveAttribute('data-previous-prop', 'false');
        expect(mocks.get).toHaveBeenCalledWith('/booking/event/event-1/my-seats');
    });

    it('keeps the booking page usable if owned seats are temporarily unavailable', async () => {
        localStorage.setItem('token', 'test-token');
        mocks.event = { ...mocks.event, hasTheaterSeating: true };
        mocks.get.mockImplementation((url: string) => {
            if (url === '/booking/event/event-1/my-seats') {
                return Promise.reject(new Error('Not deployed yet'));
            }
            if (url === '/booking/my-bookings?unpaidOnly=true') {
                return Promise.resolve({ data: { success: true, data: [] } });
            }
            return Promise.resolve({ data: { success: true, data: mocks.event } });
        });

        render(<BookTicketPage />);

        await waitFor(() => expect(screen.getByTestId('highlighted-seats'))
            .toHaveAttribute('data-seats', '[]'));
        expect(await screen.findByText('Instant General Admission')).toBeInTheDocument();
    });

    it('opens QR tickets after an instant general-admission booking', async () => {
        const actor = userEvent.setup();
        render(<BookTicketPage />);

        expect(await screen.findByText('Instant General Admission')).toBeInTheDocument();
        await actor.click(screen.getByRole('button', { name: 'Confirm Booking' }));

        await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/booking', {
            eventId: 'event-1', holdId: undefined, numberOfTickets: 1,
        }));
        expect(mocks.push).toHaveBeenCalledWith('/bookings/booking-1/tickets');
    });

    it('holds a theater seat, submits attendee ownership, and opens its instant QR', async () => {
        const actor = userEvent.setup();
        mocks.event = {
            _id: 'event-1', title: 'Instant Theater Event', description: 'Test event',
            date: '2030-01-01T20:00:00.000Z', location: 'Cairo', category: 'Theater',
            ticketPrice: 100, remainingTickets: 1, totalTickets: 1,
            status: 'approved', hasTheaterSeating: true, requiresOrganizerApproval: false,
        };
        mocks.post.mockImplementation((url: string) => {
            if (url === '/booking/hold-seats') {
                return Promise.resolve({
                    data: {
                        success: true,
                        data: { holdId: 'hold-1', expiresAt: '2030-01-01T19:59:00.000Z' },
                    },
                });
            }
            return Promise.resolve({ data: { success: true, data: { _id: 'booking-2', status: 'confirmed' } } });
        });

        render(<BookTicketPage />);

        expect(await screen.findByText('Instant Theater Event')).toBeInTheDocument();
        await actor.click(screen.getByRole('button', { name: 'Select A1' }));
        await actor.click(screen.getByRole('button', { name: /gen\.next/ }));

        await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/booking/hold-seats', {
            eventId: 'event-1',
            seats: [{ row: 'A', seatNumber: 1, section: 'main' }],
        }));

        await actor.type(await screen.findByPlaceholderText('attendee.firstName.placeholder'), 'Mina');
        await actor.type(screen.getByPlaceholderText('attendee.lastName.placeholder'), 'Nabil');
        await actor.type(screen.getByPlaceholderText('attendee.phone.placeholder'), '01012345678');
        await actor.click(screen.getByRole('button', { name: /Get QR Tickets/i }));

        await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/booking', {
            eventId: 'event-1',
            holdId: 'hold-1',
            selectedSeats: [{
                row: 'A', seatNumber: 1, section: 'main', seatLabel: 'A1',
                attendeeFirstName: 'Mina', attendeeLastName: 'Nabil', attendeePhone: '01012345678',
            }],
        }));
        expect(mocks.push).toHaveBeenCalledWith('/bookings/booking-2/tickets');
    });

    it('holds seats as soon as they are selected, before the attendee step', async () => {
        const actor = userEvent.setup();
        mocks.event = { ...mocks.event, hasTheaterSeating: true };
        mocks.post.mockResolvedValue({ data: { success: true, data: { holdId: 'hold-1', remainingMs: 600_000 } } });

        render(<BookTicketPage />);

        expect(await screen.findByText('Instant General Admission')).toBeInTheDocument();
        await actor.click(screen.getByRole('button', { name: 'Choose seats 1 and 2' }));

        await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/booking/hold-seats', {
            eventId: 'event-1',
            seats: [
                { row: 'A', seatNumber: 1, section: 'main' },
                { row: 'A', seatNumber: 2, section: 'main' },
            ],
        }));
        expect(screen.queryByPlaceholderText('attendee.firstName.placeholder')).not.toBeInTheDocument();
    });

    it('keeps each attendee with their seat when another seat is removed', async () => {
        const actor = userEvent.setup();
        mocks.event = { ...mocks.event, hasTheaterSeating: true };
        mocks.post.mockResolvedValue({ data: { success: true, data: { holdId: 'hold-1', remainingMs: 600_000 } } });

        render(<BookTicketPage />);

        expect(await screen.findByText('Instant General Admission')).toBeInTheDocument();
        await actor.click(screen.getByRole('button', { name: 'Choose seats 1 and 2' }));
        await actor.click(screen.getByRole('button', { name: /gen\.next/ }));

        const names = await screen.findAllByPlaceholderText('attendee.firstName.placeholder');
        expect(names).toHaveLength(2);
        await actor.type(names[0], 'Mina');
        await actor.type(names[1], 'Sara');

        await actor.click(screen.getByRole('button', { name: /booking\.backToSeats/ }));
        await actor.click(await screen.findByRole('button', { name: 'Choose seats 2' }));
        await actor.click(screen.getByRole('button', { name: /gen\.next/ }));

        const remaining = await screen.findAllByPlaceholderText('attendee.firstName.placeholder');
        expect(remaining).toHaveLength(1);
        expect(remaining[0]).toHaveValue('Sara');
        expect(mocks.delete).not.toHaveBeenCalled();
    });
});
