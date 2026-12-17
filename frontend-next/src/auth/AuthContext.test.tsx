import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
    get: vi.fn(),
    post: vi.fn(),
    clearStoredAuth: vi.fn(),
}));

vi.mock('@/services/api', () => ({
    default: { get: apiMocks.get, post: apiMocks.post },
    AUTH_EXPIRED_EVENT: 'ticketing:auth-expired',
    clearStoredAuth: apiMocks.clearStoredAuth,
}));

import { AuthProvider, useAuth } from './AuthContext';

const user = {
    _id: 'user-1',
    name: 'Test User',
    email: 'test@example.com',
    role: 'Standard User' as const,
};

const Probe = () => {
    const { user: currentUser, loading, authenticated, logout, sessionError, retrySession } = useAuth();
    return (
        <>
            <span data-testid="session-error">{String(sessionError)}</span>
            <button onClick={retrySession}>Retry</button>
            <span data-testid="loading">{String(loading)}</span>
            <span data-testid="authenticated">{String(authenticated)}</span>
            <span data-testid="user">{currentUser?.email || 'none'}</span>
            <button onClick={() => void logout()}>Log out</button>
        </>
    );
};

describe('AuthProvider integration', () => {
    beforeEach(() => {
        localStorage.clear();
        apiMocks.get.mockReset();
        apiMocks.post.mockReset();
        apiMocks.clearStoredAuth.mockReset();
    });

    it('restores the cookie session after discarding legacy browser credentials', async () => {
        localStorage.setItem('token', 'old-browser-session');
        apiMocks.get.mockResolvedValue({ data: { success: true, data: user } });

        render(<AuthProvider><Probe /></AuthProvider>);
        expect(localStorage.getItem('token')).toBeNull();

        expect(await screen.findByTestId('user')).toHaveTextContent(user.email);
        expect(screen.getByTestId('authenticated')).toHaveTextContent('true');
        expect(apiMocks.get).toHaveBeenCalledWith('/user/profile');
    });

    it('drops protected UI state when the shared API layer reports session expiry', async () => {
        apiMocks.get.mockResolvedValue({ data: { success: true, data: user } });

        render(<AuthProvider><Probe /></AuthProvider>);
        await screen.findByText(user.email);
        window.dispatchEvent(new Event('ticketing:auth-expired'));

        await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('none'));
        expect(screen.getByTestId('authenticated')).toHaveTextContent('false');
    });

    it.each([
        ['a network failure', new Error('Network Error')],
        ['a server error', { response: { status: 503 } }],
    ])('does not sign the user out on %s while checking the session', async (_name, failure) => {
        apiMocks.get.mockRejectedValue(failure);

        render(<AuthProvider><Probe /></AuthProvider>);

        await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));
        expect(screen.getByTestId('session-error')).toHaveTextContent('true');
        expect(apiMocks.clearStoredAuth).not.toHaveBeenCalled();
    });

    it.each([401, 403])('clears the session when the profile request returns %i', async (status) => {
        apiMocks.get.mockRejectedValue({ response: { status } });

        render(<AuthProvider><Probe /></AuthProvider>);

        await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));
        expect(screen.getByTestId('session-error')).toHaveTextContent('false');
        expect(apiMocks.clearStoredAuth).toHaveBeenCalled();
    });

    it('restores the session when a retry succeeds', async () => {
        apiMocks.get
            .mockRejectedValueOnce(new Error('Network Error'))
            .mockResolvedValue({ data: { success: true, data: user } });
        const actor = userEvent.setup();

        render(<AuthProvider><Probe /></AuthProvider>);
        await waitFor(() => expect(screen.getByTestId('session-error')).toHaveTextContent('true'));
        await actor.click(screen.getByRole('button', { name: 'Retry' }));

        expect(await screen.findByText(user.email)).toBeInTheDocument();
        expect(screen.getByTestId('session-error')).toHaveTextContent('false');
    });

    it('keeps the session visible when server logout is unavailable', async () => {
        apiMocks.get.mockResolvedValue({ data: { success: true, data: user } });
        apiMocks.post.mockRejectedValue({ response: { data: { message: 'expired' } } });
        const actor = userEvent.setup();

        render(<AuthProvider><Probe /></AuthProvider>);
        await screen.findByText(user.email);
        await actor.click(screen.getByRole('button', { name: 'Log out' }));

        expect(screen.getByTestId('user')).toHaveTextContent(user.email);
        expect(apiMocks.clearStoredAuth).not.toHaveBeenCalled();
    });
});
