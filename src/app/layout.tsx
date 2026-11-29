import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Toaster } from "sonner";
import { SessionProvider } from "@/components/providers/session-provider";
import { OfflineIndicator } from "@/components/offline-indicator";
import { ServiceWorkerRegister } from "@/components/sw-register";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const SITE_TITLE = "Sola Scriptura — Bible Reading Tracker";
const SITE_DESCRIPTION =
  "Track your daily Bible reading, build streaks, and reflect on Scripture with a simple, beautiful journal.";

export const viewport: Viewport = {
  themeColor: "#1c1917",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
};

// AUTH_URL is a runtime variable and no longer reaches the Docker build stage, so the
// production domain is committed here. AUTH_URL still wins when it is set.
const SITE_URL =
  // `||`, not `??`: a Coolify variable left blank is an empty string, and new URL("")
  // throws, which would break every page rather than fall back.
  process.env.AUTH_URL ||
  (process.env.NODE_ENV === "production"
    ? "https://bible.cgdev.site"
    : "http://localhost:3000");

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: SITE_TITLE,
    template: "%s | Sola Scriptura",
  },
  description: SITE_DESCRIPTION,
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Scriptura",
  },
  openGraph: {
    type: "website",
    siteName: "Sola Scriptura",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
  robots: {
    index: false,
    follow: false,
    googleBot: {
      index: false,
      follow: false,
    },
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        <SessionProvider>{children}</SessionProvider>
        <Toaster position="bottom-right" richColors />
        <OfflineIndicator />
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
