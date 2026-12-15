import type { ReactNode } from "react";

import { appName } from "../../shared/app.ts";
import { ConvexClientProvider } from "./convex-client-provider.tsx";
import "./globals.css";

export const metadata = { title: appName };

export default function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  return (
    <html lang="en">
      <body className="grid min-h-dvh place-items-center bg-neutral-50 p-6 text-neutral-950">
        <ConvexClientProvider>{children}</ConvexClientProvider>
      </body>
    </html>
  );
}
