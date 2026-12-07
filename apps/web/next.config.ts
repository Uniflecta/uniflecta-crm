import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1"],
  async rewrites() {
    const serviceOrigin = process.env.INTERNAL_SERVICE_ORIGIN;
    if (!serviceOrigin) return [];
    return [
      { source: "/auth/:path*", destination: `${serviceOrigin}/auth/:path*` },
    ];
  },
};

export default nextConfig;
