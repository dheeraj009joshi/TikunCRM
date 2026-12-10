import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The production image runs `node server.js` from `.next/standalone`.
  output: "standalone",
  // Prefer fewer/larger chunks over dozens of tiny parallel requests —
  // important behind nginx rate limits / high-latency links.
  experimental: {
    optimizePackageImports: [
      "lucide-react",
      "@radix-ui/react-icons",
      "date-fns",
      "recharts",
    ],
  },
  // Immutable hashed assets — Cloudflare/nginx can cache aggressively.
  headers: async () => [
    {
      source: "/_next/static/:path*",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=31536000, immutable",
        },
      ],
    },
  ],
};

export default nextConfig;
