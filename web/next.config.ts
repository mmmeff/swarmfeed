import type { NextConfig } from "next";

const distDir = process.env["NEXT_DIST_DIR"]?.trim();
const convexUrl = process.env["NEXT_PUBLIC_CONVEX_URL"]?.trim();

const nextConfig = {
  devIndicators: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
  ...(distDir !== undefined && distDir.length > 0 ? { distDir } : {}),
  ...(convexUrl !== undefined && convexUrl.length > 0
    ? { env: { NEXT_PUBLIC_CONVEX_URL: convexUrl } }
    : {}),
  reactStrictMode: true,
  typedRoutes: true,
} satisfies NextConfig;

export default nextConfig;
