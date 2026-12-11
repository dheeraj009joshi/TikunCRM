import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

export type UserRole = 'super_admin' | 'dealership_owner' | 'dealership_admin' | 'salesperson' | 'bdc';

export interface User {
    id: string;
    email: string;
    first_name: string;
    last_name: string;
    role: UserRole;
    dealership_id: string | null;
    /** Resolved Carvamonos org id from /me (when user.dealership_id is stale/null) */
    org_dealership_id?: string | null;
    is_active: boolean;
    email_config_verified?: boolean;
    must_change_password?: boolean;
    /** Separate password for Twilio / dealership email config APIs */
    config_access_password_set?: boolean;
}

interface AuthState {
    user: User | null;
    token: string | null;
    refreshToken: string | null;
    isAuthenticated: boolean;
    isLoading: boolean;
    /** False until zustand persist has rehydrated from localStorage */
    hasHydrated: boolean;
    setAuth: (user: User, token: string, refreshToken?: string) => void;
    setTokens: (token: string, refreshToken: string) => void;
    logout: () => void;
    updateUser: (user: Partial<User>) => void;
    setLoading: (isLoading: boolean) => void;
    setHasHydrated: (hasHydrated: boolean) => void;
}

export const useAuthStore = create<AuthState>()(
    persist(
        (set) => ({
            user: null,
            token: null,
            refreshToken: null,
            isAuthenticated: false,
            isLoading: false,
            hasHydrated: false,
            setAuth: (user, token, refreshToken) => {
                localStorage.setItem('auth_token', token);
                if (refreshToken) {
                    localStorage.setItem('refresh_token', refreshToken);
                }
                set({ user, token, refreshToken: refreshToken || null, isAuthenticated: true, isLoading: false });
            },
            setTokens: (token, refreshToken) => {
                localStorage.setItem('auth_token', token);
                localStorage.setItem('refresh_token', refreshToken);
                set({ token, refreshToken });
            },
            logout: () => {
                localStorage.removeItem('auth_token');
                localStorage.removeItem('refresh_token');
                set({ user: null, token: null, refreshToken: null, isAuthenticated: false, isLoading: false });
            },
            updateUser: (userData) =>
                set((state) => ({
                    user: state.user ? { ...state.user, ...userData } : null
                })),
            setLoading: (isLoading) => set({ isLoading }),
            setHasHydrated: (hasHydrated) => set({ hasHydrated }),
        }),
        {
            name: 'auth-storage',
            storage: createJSONStorage(() => localStorage),
            partialize: (state) => ({
                user: state.user,
                token: state.token,
                refreshToken: state.refreshToken,
                isAuthenticated: state.isAuthenticated,
            }),
            onRehydrateStorage: () => (state) => {
                state?.setHasHydrated(true);
                // Keep legacy token keys in sync with persisted session
                if (state?.token) {
                    localStorage.setItem('auth_token', state.token);
                }
                if (state?.refreshToken) {
                    localStorage.setItem('refresh_token', state.refreshToken);
                }
            },
        }
    )
);
