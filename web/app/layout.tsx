import localFont from "next/font/local";
import type { ReactNode } from "react";

import { appName } from "../../shared/app.ts";
import { ConvexClientProvider } from "./convex-client-provider.tsx";
import "./globals.css";

const sans = localFont({
  src: "./fonts/host-grotesk-latin.woff2",
  variable: "--font-host-grotesk",
  weight: "300 800",
});

const mono = localFont({
  src: "./fonts/jetbrains-mono-latin.woff2",
  variable: "--font-jetbrains-mono",
  weight: "100 800",
});

export const metadata = { title: appName };

export default function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        <ConvexClientProvider>{children}</ConvexClientProvider>
      </body>
    </html>
  );
}
