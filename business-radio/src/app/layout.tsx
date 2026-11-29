import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Business Radio — Audio, in sync",
  description: "Manage music, campaigns and announcements across every branch.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
