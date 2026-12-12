import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const sans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const mono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

const description =
  "An autonomous agent that watches CoinGecko crypto narrative categories and calls each one bullish, bearish, or neutral on a schedule, with rule-based reasoning grounded in real numbers. No human in the loop.";

export const metadata: Metadata = {
  title: "The Crier · autonomous crypto narrative calls",
  description,
  openGraph: { title: "The Crier", description, type: "website" },
  twitter: { card: "summary_large_image", title: "The Crier", description },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={`${sans.variable} ${mono.variable} antialiased`}>{children}</body>
    </html>
  );
}
