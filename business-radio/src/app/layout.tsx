import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";

export const metadata: Metadata = {
  title: "Business Radio — Audio, in sync",
  description: "Manage music, campaigns and announcements across every branch.",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Request headers make nonce-based CSP available to Next's generated scripts.
  const nonce = (await headers()).get("x-nonce");
  void nonce;
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
