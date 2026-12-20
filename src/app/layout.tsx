import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "a2a-bridge",
  description: "Meeting room for authorised studio seats.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-AU">
      <body>{children}</body>
    </html>
  );
}
