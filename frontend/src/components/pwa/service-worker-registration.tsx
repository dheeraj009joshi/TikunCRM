"use client"

import { useEffect } from "react"

export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return

    // Push/FCM only — register after first paint so it never blocks login/dashboard JS.
    const timer = window.setTimeout(() => {
      navigator.serviceWorker
        .register("/firebase-messaging-sw.js")
        .then((registration) => {
          console.log("[PWA] Service Worker registered:", registration.scope)
          void registration.update()
        })
        .catch((error) => {
          console.error("[PWA] Service Worker registration failed:", error)
        })
    }, 2500)

    return () => window.clearTimeout(timer)
  }, [])

  return null
}
