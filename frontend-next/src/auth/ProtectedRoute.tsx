"use client";
import { useRouter } from "next/navigation";
import { useAuth } from "./AuthContext";
import { useEffect, ReactNode } from "react";
import { UserRole } from "../types/auth";
import Loader from "@/components/shared/Loader";
import { useLanguage } from "@/contexts/LanguageContext";

const SessionUnavailable = ({ onRetry }: { onRetry: () => void }) => {
    const { t } = useLanguage();
    return (
        <div
            role="alert"
            style={{ minHeight: '60vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '1rem', padding: '2rem', textAlign: 'center' }}
        >
            <h2 style={{ margin: 0 }}>{t('session.unavailable.title')}</h2>
            <p style={{ margin: 0, opacity: 0.8 }}>{t('session.unavailable.message')}</p>
            <button
                type="button"
                onClick={onRetry}
                style={{ padding: '0.7rem 1.5rem', borderRadius: '10px', border: 'none', background: '#8b5cf6', color: '#fff', fontWeight: 600, cursor: 'pointer' }}
            >
                {t('session.unavailable.retry')}
            </button>
        </div>
    );
};

interface ProtectedRouteProps {
    children: ReactNode;
    requiredRole?: UserRole | UserRole[];
}

export const ProtectedRoute = ({ children, requiredRole }: ProtectedRouteProps) => {
    const { user, loading, sessionError, retrySession } = useAuth();
    const router = useRouter();

    useEffect(() => {
        if (!loading && !user) {
            if (sessionError) return;
            router.replace("/login");
        } else if (!loading && user && requiredRole) {
            const roles = Array.isArray(requiredRole) ? requiredRole : [requiredRole];
            if (!roles.includes(user.role)) {
                router.replace("/events");
            }
        }
    }, [user, loading, sessionError, requiredRole, router]);

    if (loading) {
        return <Loader message="Checking your session..." />;
    }

    if (!user) {
        if (sessionError) return <SessionUnavailable onRetry={retrySession} />;
        return <Loader message="Redirecting to sign in..." />;
    }

    if (requiredRole) {
        const roles = Array.isArray(requiredRole) ? requiredRole : [requiredRole];
        if (!roles.includes(user.role)) return <Loader message="Redirecting..." />;
    }

    return <>{children}</>;
};
