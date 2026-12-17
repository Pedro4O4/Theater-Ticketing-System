"use client";
import React, { createContext, useCallback, useContext, useEffect, useState, ReactNode } from "react";
import { toast } from "react-toastify";
import api, { AUTH_EXPIRED_EVENT, clearStoredAuth } from "../services/api";
import { User, ApiResponse, AuthResponse } from "../types/auth";

interface LoginResult {
    success: boolean;
    user?: User;
    error?: string;
    requiresVerification?: boolean;
    requiresPasswordChange?: boolean;
    email?: string;
}

interface AuthContextType {
    user: User | null;
    authenticated: boolean;
    isAuthenticated: boolean;
    isAdmin: boolean;
    isOrganizer: boolean;
    isScanner: boolean;
    login: (credentials: { email: string; password: string }) => Promise<LoginResult>;
    logout: () => Promise<{ success: boolean; error?: string }>;
    updateUser: (userData: Partial<User>) => void;
    loading: boolean;
    /** True when the session could not be checked (offline or server error). */
    sessionError: boolean;
    retrySession: () => void;
}

/** Only these responses say that the stored session is no longer valid. */
const isSignedOutResponse = (error: unknown) => {
    const status = (error as { response?: { status?: number } } | null)?.response?.status;
    return status === 401 || status === 403;
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
    const [user, setUser] = useState<User | null>(null);
    const [authenticated, setAuthenticated] = useState(false);
    const [loading, setLoading] = useState(true);
    const [sessionError, setSessionError] = useState(false);
    const [sessionAttempt, setSessionAttempt] = useState(0);

    const retrySession = useCallback(() => {
        setLoading(true);
        setSessionError(false);
        setSessionAttempt(attempt => attempt + 1);
    }, []);

    useEffect(() => {
        let active = true;
        const resetAuth = () => {
            if (!active) return;
            setUser(null);
            setAuthenticated(false);
            setSessionError(false);
            setLoading(false);
        };
        const fetchUser = async () => {
            try {
                const res = await api.get<ApiResponse<User>>("/user/profile");
                if (!active) return;
                if (res.data.success) {
                    setUser(res.data.data);
                    setAuthenticated(true);
                    setSessionError(false);
                } else {
                    resetAuth();
                }
            } catch (error) {
                if (isSignedOutResponse(error)) {
                    clearStoredAuth();
                    resetAuth();
                } else if (active) {
                    setSessionError(true);
                }
            } finally {
                if (active) setLoading(false);
            }
        };

        localStorage.removeItem('token');
        localStorage.removeItem('isAuthenticated');
        window.addEventListener(AUTH_EXPIRED_EVENT, resetAuth);
        void fetchUser();
        return () => {
            active = false;
            window.removeEventListener(AUTH_EXPIRED_EVENT, resetAuth);
        };
    }, [sessionAttempt]);

    const login = async (credentials: { email: string; password: string }): Promise<LoginResult> => {
        try {
            const response = await api.post<AuthResponse>("/auth/login", credentials);

            if (response.data && response.data.success && response.data.data) {
                const { user } = response.data.data;
                setUser(user);
                setAuthenticated(true);
                setSessionError(false);
                return { success: true, user };
            }

            return { success: false, error: "Login failed" };
        } catch (err: any) {
            const errorData = err.response?.data;
            const messageData = typeof errorData?.message === 'object' ? errorData.message : errorData;
            const errorMsg = typeof errorData?.message === 'string' ? errorData.message : messageData?.message;

            // Handle admin-created users needing password change
            if (err.response?.status === 403 && (messageData?.requiresPasswordChange || errorData?.requiresPasswordChange)) {
                return {
                    success: false,
                    requiresPasswordChange: true,
                    email: messageData?.email || errorData?.email,
                    error: messageData?.message || errorData?.message || 'Please set your own password.'
                };
            }

            // Handle verification required
            if (err.response?.status === 403 && (messageData?.requiresVerification || errorData?.requiresVerification || (typeof errorMsg === 'string' && errorMsg.toLowerCase().includes("verify")))) {
                return {
                    success: false,
                    requiresVerification: true,
                    email: credentials.email,
                    error: errorMsg || "Verification required"
                };
            }

            return { success: false, error: errorMsg || "Login failed" };
        }
    };

    const logout = async () => {
        try {
            await api.post('/auth/logout');
            clearStoredAuth();
            toast.success("Logged out successfully");
            return { success: true };
        } catch (error: any) {
            toast.error("Could not sign out. Please try again.");
            return { success: false, error: error.response?.data?.message || "Error logging out" };
        }
    };

    const updateUser = (userData: Partial<User>) => {
        setUser(prev => prev ? { ...prev, ...userData } : null);
    };

    return (
        <AuthContext.Provider value={{
            user,
            authenticated,
            isAuthenticated: authenticated,
            isAdmin: user?.role === 'System Admin',
            isOrganizer: user?.role === 'Organizer',
            isScanner: user?.role === 'Scanner',
            login,
            logout,
            updateUser,
            loading,
            sessionError,
            retrySession
        }}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error("useAuth must be used within an AuthProvider");
    }
    return context;
};
