import type { NextConfig } from "next";
import path from "path";
import { fileURLToPath } from "url";

const appRoot = path.dirname(fileURLToPath(import.meta.url));
const upstream = new URL(process.env.API_UPSTREAM_URL || "http://localhost:8000");
if (!["http:", "https:"].includes(upstream.protocol) || upstream.username ||
    upstream.password || upstream.pathname !== "/" || upstream.search || upstream.hash) {
  throw new Error("API_UPSTREAM_URL must be an HTTP(S) origin");
}

const securityHeaders = [
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
];

const nextConfig: NextConfig = {
  async rewrites() {
    return [
      { source: "/api/v1/:path*", destination: `${upstream.origin}/api/v1/:path*` },
      { source: "/uploads/:path*", destination: `${upstream.origin}/uploads/:path*` },
    ];
  },
  turbopack: {
    root: appRoot,
  },
  async headers() {
    return [
      {
        // Apply security headers to all routes
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
