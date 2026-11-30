import type { Metadata } from "next";
import { headers } from "next/headers";
import { AppDialogsProvider } from "@/components/app-dialogs";
import "./globals.css";

export const metadata: Metadata = {
  title: "Beluga Radio — Audio for every branch",
  description: "Manage music, campaigns and announcements across every branch.",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Request headers make nonce-based CSP available to Next's generated scripts.
  const nonce = (await headers()).get("x-nonce");
  void nonce;
  return (
    <html lang="en">
      <body><AppDialogsProvider>{children}</AppDialogsProvider></body>
    </html>
  );
}
