import path from "node:path";
import type { NextConfig } from "next";

// The browser only ever talks to the web origin; /api/* is proxied to Express.
// Same-origin means the session cookie stays first-party and no CORS is needed.
const API_URL = process.env.API_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  output: "standalone",
  // Monorepo: trace dependencies from the repo root so the workspace package is included.
  outputFileTracingRoot: path.join(import.meta.dirname, "../../"),
  transpilePackages: ["@docchat/shared"],
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
