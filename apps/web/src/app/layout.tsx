import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

// Set on public demo deployments, e.g. "Demo: don't upload sensitive documents."
const DEMO_NOTICE = process.env.NEXT_PUBLIC_DEMO_NOTICE;

export const metadata: Metadata = {
  title: "DocChat: ask your documents",
  description: "Upload your documents and get answers with sources you can check.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex h-full flex-col font-sans">
        {DEMO_NOTICE && (
          <div role="note" className="shrink-0 bg-amber-100 px-4 py-1.5 text-center text-xs text-amber-900">
            {DEMO_NOTICE}
          </div>
        )}
        <div className="min-h-0 flex-1">{children}</div>
      </body>
    </html>
  );
}
