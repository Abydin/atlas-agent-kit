export const dynamic = "force-dynamic";
export const revalidate = 0;

import "./globals.css";
import type { Metadata } from "next";
import { Chakra_Petch, IBM_Plex_Mono } from "next/font/google";
import { WakeIndicator } from "@/components/WakeIndicator";
import { ActivityBar } from "@/components/ActivityBar";

const display = Chakra_Petch({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-display",
});

const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-mono",
});

export const metadata: Metadata = {
  title: "Cockpit",
  description: "Atlas command console",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${mono.variable}`}>
      <body className="antialiased">
        <WakeIndicator />
        <ActivityBar />
        {children}
      </body>
    </html>
  );
}
