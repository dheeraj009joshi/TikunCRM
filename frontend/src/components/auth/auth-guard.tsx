"use client"

import * as React from "react"
import { useRouter, usePathname } from "next/navigation"
import { useAuthStore } from "@/stores/auth-store"
import { Loader2 } from "lucide-react"

const AUTH_PUBLIC_PATHS = ["/login", "/forgot-password", "/reset-password"]
/** Paths anyone can open without auth (includes guest QR share links) */
const PUBLIC_PATHS = [...AUTH_PUBLIC_PATHS, "/g/", "/s/", "/partner"]
const LANDING_PAGE_PATH = "/"
const CHANGE_PASSWORD_PATH = "/change-password"
/** Fail fast — never block the shell on a multi-second Azure RTT */
const AUTH_FETCH_TIMEOUT_MS = 4_000

function apiBase(): string {
    return process.env.NEXT_PUBLIC_API_URL || "https://api.tikuncrm.com/api/v1"
}

function currentPathIsPublic(): boolean {
    if (typeof window === "undefined") return false
    const path = window.location.pathname
    return path === LANDING_PAGE_PATH || PUBLIC_PATHS.some((item) => path.startsWith(item))
}

function shouldRedirectAuthenticatedToDashboard(pathname: string): boolean {
    if (pathname === LANDING_PAGE_PATH) return true
    return AUTH_PUBLIC_PATHS.some((path) => pathname.startsWith(path))
}

async function fetchWithTimeout(
    input: string,
    init: RequestInit,
    timeoutMs: number
): Promise<Response> {
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), timeoutMs)
    try {
        return await fetch(input, { ...init, signal: controller.signal })
    } finally {
        window.clearTimeout(timer)
    }
}

export function AuthGuard({ children }: { children: React.ReactNode }) {
    const { isAuthenticated, user, hasHydrated, setAuth, logout, updateUser } = useAuthStore()
    const router = useRouter()
    const pathname = usePathname()
    const [isInitialized, setIsInitialized] = React.useState(false)
    const didBackgroundValidate = React.useRef(false)

    const isLandingPage = pathname === LANDING_PAGE_PATH
    const isPublicPath = isLandingPage || PUBLIC_PATHS.some((path) => pathname.startsWith(path))
    const isChangePasswordPath = pathname.startsWith(CHANGE_PASSWORD_PATH)

    // Persist rehydration is normally instant; don't spin forever if it stalls.
    React.useEffect(() => {
        if (hasHydrated) return
        const t = window.setTimeout(() => {
            useAuthStore.getState().setHasHydrated(true)
        }, 250)
        return () => window.clearTimeout(t)
    }, [hasHydrated])

    React.useEffect(() => {
        if (!hasHydrated) return

        let cancelled = false

        const finish = () => {
            if (!cancelled) setIsInitialized(true)
        }

        const redirectIfNeeded = (nextUser: typeof user) => {
            if (nextUser?.must_change_password && !isChangePasswordPath) {
                router.replace("/change-password?required=true")
                return
            }
            if (shouldRedirectAuthenticatedToDashboard(pathname)) {
                router.replace("/dashboard")
            }
        }

        const validateInBackground = async (token: string) => {
            if (didBackgroundValidate.current) return
            didBackgroundValidate.current = true
            try {
                const response = await fetchWithTimeout(
                    `${apiBase()}/auth/me`,
                    { headers: { Authorization: `Bearer ${token}` } },
                    AUTH_FETCH_TIMEOUT_MS
                )
                if (cancelled) return
                if (response.ok) {
                    const userData = await response.json()
                    setAuth(userData, token)
                    if (userData.must_change_password && !isChangePasswordPath) {
                        router.replace("/change-password?required=true")
                    }
                    return
                }

                const errorBody = await response.json().catch(() => ({}))
                const detail = errorBody?.detail
                const isDeactivated =
                    response.status === 403 &&
                    (detail === "account_deactivated" || detail === "User account is deactivated")

                if (isDeactivated) {
                    logout()
                    router.replace("/login?deactivated=1")
                    return
                }

                const refreshToken = localStorage.getItem("refresh_token")
                if (!refreshToken) {
                    logout()
                    if (!currentPathIsPublic()) router.replace("/login")
                    return
                }

                const refreshResponse = await fetchWithTimeout(
                    `${apiBase()}/auth/refresh`,
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ refresh_token: refreshToken }),
                    },
                    AUTH_FETCH_TIMEOUT_MS
                )
                if (cancelled) return
                if (!refreshResponse.ok) {
                    logout()
                    if (!currentPathIsPublic()) router.replace("/login")
                    return
                }
                const refreshData = await refreshResponse.json()
                localStorage.setItem("auth_token", refreshData.access_token)
                if (refreshData.refresh_token) {
                    localStorage.setItem("refresh_token", refreshData.refresh_token)
                }
                setAuth(refreshData.user, refreshData.access_token, refreshData.refresh_token)
                if (refreshData.user?.must_change_password && !isChangePasswordPath) {
                    router.replace("/change-password?required=true")
                }
            } catch (error) {
                // Network/timeout — keep the persisted session; do not hard-logout.
                didBackgroundValidate.current = false
                console.warn("Background auth validation skipped:", error)
            }
        }

        const initAuth = async () => {
            const storedToken =
                localStorage.getItem("auth_token") || useAuthStore.getState().token

            // Logged out / anonymous
            if (!storedToken) {
                didBackgroundValidate.current = false
                if (!currentPathIsPublic()) router.replace("/login")
                finish()
                return
            }

            // Persisted session — paint the app immediately, refresh /me in background.
            const state = useAuthStore.getState()
            if (state.isAuthenticated && state.user) {
                redirectIfNeeded(state.user)
                finish()
                void validateInBackground(storedToken)
                return
            }

            // Token without hydrated user (rare) — short fetch, then continue.
            try {
                const response = await fetchWithTimeout(
                    `${apiBase()}/auth/me`,
                    { headers: { Authorization: `Bearer ${storedToken}` } },
                    AUTH_FETCH_TIMEOUT_MS
                )
                if (cancelled) return

                if (response.ok) {
                    const userData = await response.json()
                    setAuth(userData, storedToken)
                    redirectIfNeeded(userData)
                    finish()
                    return
                }

                const refreshToken = localStorage.getItem("refresh_token")
                if (refreshToken) {
                    const refreshResponse = await fetchWithTimeout(
                        `${apiBase()}/auth/refresh`,
                        {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ refresh_token: refreshToken }),
                        },
                        AUTH_FETCH_TIMEOUT_MS
                    )
                    if (cancelled) return
                    if (refreshResponse.ok) {
                        const refreshData = await refreshResponse.json()
                        localStorage.setItem("auth_token", refreshData.access_token)
                        if (refreshData.refresh_token) {
                            localStorage.setItem("refresh_token", refreshData.refresh_token)
                        }
                        setAuth(
                            refreshData.user,
                            refreshData.access_token,
                            refreshData.refresh_token
                        )
                        redirectIfNeeded(refreshData.user)
                        finish()
                        return
                    }
                }

                logout()
                if (!currentPathIsPublic()) router.replace("/login")
            } catch (error) {
                console.warn("Auth bootstrap failed:", error)
                // Keep token; allow public routes. Protected routes still need a user —
                // without one, send to login rather than hanging on Loading.
                if (!useAuthStore.getState().user && !currentPathIsPublic()) {
                    router.replace("/login")
                }
            }
            finish()
        }

        void initAuth()
        return () => {
            cancelled = true
        }
        // Do NOT depend on pathname — re-bootstrapping auth on every sidebar click
        // freezes the shell until /auth/me finishes and makes taps look dead for seconds.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hasHydrated, isAuthenticated, user?.id])

    // Password / public-route redirects only — never block paint.
    React.useEffect(() => {
        if (!hasHydrated || !isInitialized || !isAuthenticated || !user) return
        if (user.must_change_password && !isChangePasswordPath) {
            router.replace("/change-password?required=true")
            return
        }
        if (shouldRedirectAuthenticatedToDashboard(pathname)) {
            router.replace("/dashboard")
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hasHydrated, isInitialized, isAuthenticated, user?.id, user?.must_change_password, pathname, isChangePasswordPath])

    // Soft org_dealership_id backfill — never blocks rendering
    React.useEffect(() => {
        if (!hasHydrated || !isInitialized) return
        const token = useAuthStore.getState().token
        const current = useAuthStore.getState().user
        if (!token || !current || current.org_dealership_id) return
        const controller = new AbortController()
        const timer = window.setTimeout(() => controller.abort(), AUTH_FETCH_TIMEOUT_MS)
        fetch(`${apiBase()}/auth/me`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: controller.signal,
        })
            .then((res) => (res.ok ? res.json() : null))
            .then((data) => {
                if (data) updateUser(data)
            })
            .catch(() => {})
            .finally(() => window.clearTimeout(timer))
        return () => {
            controller.abort()
            window.clearTimeout(timer)
        }
    }, [hasHydrated, isInitialized, user?.id, updateUser])

    // Public routes (login etc.) must never sit behind a full-screen spinner.
    // Show them immediately while auth finishes in the background.
    const allowPublicWithoutInit = isPublicPath && !isAuthenticated

    if ((!hasHydrated || !isInitialized) && !allowPublicWithoutInit) {
        return (
            <div className="flex h-screen w-screen items-center justify-center bg-background">
                <div className="flex flex-col items-center gap-2">
                    <Loader2 className="h-8 w-8 animate-spin text-primary" />
                    <p className="text-sm font-medium text-muted-foreground">Loading...</p>
                </div>
            </div>
        )
    }

    return <>{children}</>
}
