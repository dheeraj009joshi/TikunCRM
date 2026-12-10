import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "@/components/theme-provider";
import { ServiceWorkerRegistration } from "@/components/pwa/service-worker-registration";
import { Toaster } from "@/components/ui/toaster";
import { QueryProvider } from "@/components/providers/query-provider";

// Authenticated CRM shell uses useSearchParams extensively (sidebar, filters, auth).
// Force dynamic rendering so `next build` does not fail CSR-bailout prerenders.
export const dynamic = "force-dynamic";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
  preload: true,
});

const APP_NAME = "TikunCRM";
const APP_DESCRIPTION = "Next-gen CRM for multi-level lead management";
const BASE_URL = process.env.NEXT_PUBLIC_APP_URL || "https://tikuncrm.com";

export const metadata: Metadata = {
  metadataBase: new URL(BASE_URL),
  title: {
    default: `${APP_NAME} | Modern Lead Management`,
    template: `%s | ${APP_NAME}`,
  },
  description: APP_DESCRIPTION,
  manifest: "/manifest.json",
  icons: {
    icon: [
      { url: "/brand/app-icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/brand/app-icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    shortcut: "/brand/app-icon-192.png",
    apple: "/brand/apple-touch-icon.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: APP_NAME,
  },
  formatDetection: {
    telephone: false,
  },
  openGraph: {
    type: "website",
    url: BASE_URL,
    siteName: APP_NAME,
    title: `${APP_NAME} | Modern Lead Management`,
    description: APP_DESCRIPTION,
  },
  twitter: {
    card: "summary_large_image",
    title: `${APP_NAME} | Modern Lead Management`,
    description: APP_DESCRIPTION,
  },
  // Optional: set NEXT_PUBLIC_FB_APP_ID in .env to remove fb:app_id warning in Facebook Debugger
  ...(process.env.NEXT_PUBLIC_FB_APP_ID && {
    other: { "fb:app_id": process.env.NEXT_PUBLIC_FB_APP_ID },
  }),
};

export const viewport: Viewport = {
  themeColor: "#2563eb",
  width: "device-width",
  initialScale: 1,
};

import { AuthGuard } from "@/components/auth/auth-guard"

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${inter.variable} ${inter.className} antialiased`} suppressHydrationWarning>
                <ThemeProvider
                    attribute="class"
                    defaultTheme="dark"
                    enableSystem
                    disableTransitionOnChange
                >
                    <QueryProvider>
                        <ServiceWorkerRegistration />
                        <AuthGuard>
                            {children}
                        </AuthGuard>
                        <Toaster />
                    </QueryProvider>
                </ThemeProvider>
      </body>
    </html>
  );
}
