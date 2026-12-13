import type { Metadata } from "next";
import "./globals.css";
import BackToTop from "@/components/BackToTop";
import NavBar from "@/components/NavBar";

export const metadata: Metadata = {
  title: "Trend Scout",
  description: "Paper-only research assistant: real-world changes the market has not priced, written up as thesis cards and scored against SPY.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@500;700&family=Space+Grotesk:wght@500;600;700&display=swap" />
      </head>
      <body>
        <NavBar />
        <div className="page">
          <main>{children}</main>
        </div>
        <BackToTop />
      </body>
    </html>
  );
}
