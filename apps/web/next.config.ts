import type { NextConfig } from 'next';

/**
 * The UI is a static export served by the API Worker as static assets (ARCHITECTURE ADR-013).
 * Static exports can't use Cache Components / Partial Prefetching, rewrites, headers or the
 * default image optimizer (see node_modules/next/dist/docs/app/guides/static-exports.md).
 * Security headers come from `public/_headers`; the per-page CSP meta tag is added by
 * `scripts/postbuild.ts` after the build.
 */
const nextConfig: NextConfig = {
  output: 'export',
  reactStrictMode: true,
  images: { unoptimized: true },
  transpilePackages: ['@nexus/shared', '@nexus/core'],
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
};

export default nextConfig;
