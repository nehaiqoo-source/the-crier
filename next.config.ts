import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: {
    root: process.cwd(),
  },
  // Route handlers read these JSON files from disk at request time.
  outputFileTracingIncludes: {
    "/api/**": ["./data/log.json", "./data/runs.json"],
    "/agent": ["./data/runs.json"],
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "coin-images.coingecko.com" },
      { protocol: "https", hostname: "assets.coingecko.com" },
    ],
  },
};

export default nextConfig;
