import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import SolanaProvider from "@/components/SolanaProvider";
import "./globals.css";

const sans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const mono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

const description =
  "Crier Market: an autonomous agent that calls crypto narrative categories bullish, bearish, or neutral on a schedule, then lets anyone stake devnet SOL alongside its calls, with pari-mutuel payouts when each round resolves.";

export const metadata: Metadata = {
  title: "Crier Market · agent calls, public stakes",
  description,
  openGraph: { title: "Crier Market", description, type: "website" },
  twitter: { card: "summary_large_image", title: "Crier Market", description },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={`${sans.variable} ${mono.variable} antialiased`}>
        <SolanaProvider>{children}</SolanaProvider>
      </body>
    </html>
  );
}
