import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    post: vi.fn(),
    login: vi.fn(),
    push: vi.fn(),
}));

vi.mock('@/services/api', () => ({ default: { post: mocks.post } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ login: mocks.login }) }));
vi.mock('@/contexts/LanguageContext', () => ({
    useLanguage: () => ({ t: (key: string) => key, isRTL: false }),
}));
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import LoginForm from './LoginForm';

describe('LoginForm verification', () => {
    it('accepts a pasted code and sends it with the typed password', async () => {
        const actor = userEvent.setup();
        mocks.login
            .mockResolvedValueOnce({ success: false, requiresVerification: true })
            .mockResolvedValue({ success: true });
        mocks.post.mockResolvedValue({ data: { success: true } });

        const { container } = render(<LoginForm />);

        await actor.type(container.querySelector('input[name="email"]')!, 'User@Example.com');
        await actor.type(container.querySelector('input[name="password"]')!, 'typed-password');
        fireEvent.submit(container.querySelector('form')!);

        expect(await screen.findByText('otp.enter')).toBeInTheDocument();
        fireEvent.paste(container.querySelector('#otp-0')!, { clipboardData: { getData: () => '246810' } });
        fireEvent.submit(container.querySelector('form.otp-form')!);

        await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/auth/verify-registration', {
            email: 'user@example.com',
            otp: '246810',
            password: 'typed-password',
        }));
    });
});
