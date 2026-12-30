import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// #177: Ensure custom .next directory exists (e.g. tmpfs for faster builds)
const distDir = process.env.NEXT_DIST_DIR || '.next';
if (distDir !== '.next' && !fs.existsSync(distDir)) {
  fs.mkdirSync(distDir, { recursive: true });
  console.log(`[next.config] Created distDir: ${distDir}`);
}

// allowedDevOrigins — from env only (no blocking network calls at import).
// Previously this ran `curl ifconfig.me` / `dig` via execSync on every config
// load, stalling dev/build/test startup on network timeouts. Set EXTERNAL_IP
// explicitly when remote dev access is needed.
const origins = ['localhost:3000'];
const externalIp = (process.env.EXTERNAL_IP || '').trim();
if (externalIp) {
  origins.push(externalIp, `${externalIp}:3000`);
} else if (process.env.NODE_ENV !== 'production') {
  console.warn('[next.config] EXTERNAL_IP not set — remote dev access disabled (set EXTERNAL_IP to enable)');
}

/** @type {import('next').NextConfig} */
let nextConfig = {
  distDir,
  allowedDevOrigins: origins,
  typescript: { ignoreBuildErrors: false },
  devIndicators: { buildActivity: false },
  cacheMaxMemorySize: 50 * 1024 * 1024,
  experimental: {
    // Client Router Cache: keep prefetched segments for 30s on dynamic routes
    // (Next 16 default staleTimes.dynamic=0 makes every hover re-prefetch and
    // every navigation a fresh server render). Marketing pages prefetch far
    // less since site-header/site-footer set prefetch={false}, but anything
    // that does prefetch shouldn't immediately expire.
    staleTimes: { dynamic: 30, static: 300 },
    optimizePackageImports: ['lucide-react', '@radix-ui/react-*', '@dnd-kit/core', '@dnd-kit/sortable', 'recharts', 'date-fns', '@tanstack/react-table', '@tanstack/react-query'],
    // SLIM_BUILD=1 (scripts/start-slim.sh --build): cap build workers to one so
    // `next build` stays under ~1.5GB on 2-CPU / low-RAM boxes. Slower, but it
    // finishes instead of the worker being killed. Unset = Next default.
    ...(process.env.SLIM_BUILD ? { cpus: 1 } : {}),
  },
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: '**.gravatar.com' },
      { protocol: 'https', hostname: '**.googleusercontent.com' },
      { protocol: 'https', hostname: '*.public.blob.vercel-storage.com' },
      { protocol: 'https', hostname: '*.r2.cloudflarestorage.com' },
      { protocol: 'https', hostname: '*.s3.amazonaws.com' },
      { protocol: 'https', hostname: 'images.unsplash.com' },
    ],
    formats: ['image/avif', 'image/webp'],
    minimumCacheTTL: 86400,
    deviceSizes: [640, 750, 828, 1080, 1200, 1920],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
  },
  compress: true,
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  serverExternalPackages: ['pg', 'pg-boss', 'nodemailer'],
  transpilePackages: ['@xyflow/react'],
  // #5242: conventional URLs that are not public pages must not hit the login
  // wall. Redirects run before proxy.ts, so no auth gate is involved.
  async redirects() {
    return [
      { source: '/privacy', destination: '/legal/privacy', permanent: true },
      { source: '/terms', destination: '/legal/terms', permanent: true },
      { source: '/about', destination: '/abetworks', permanent: true },
    ];
  },
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        // #1839: deny sensitive browser features by default (empty allowlist).
        // Extended beyond camera/mic/geo to also block payment, USB, sensors,
        // and FLoC/Topics interest-cohort tracking.
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=(), interest-cohort=()' },
        // #1839: cross-origin isolation hardening — mitigates cross-window
        // attacks / XS-Leaks by severing the opener relationship with
        // cross-origin windows.
        { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
        { key: 'X-DNS-Prefetch-Control', value: 'on' },
        ...(process.env.NODE_ENV === 'production' ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' }] : []),
        // Content-Security-Policy is intentionally NOT set here. It is emitted
        // PER-REQUEST from proxy.ts (Next 16 middleware) with a fresh nonce so
        // script-src can drop 'unsafe-inline' (#1070). proxy.ts is the SINGLE
        // source of truth for the CSP — do not add a static CSP header here or
        // it will conflict with / override the per-request nonce policy.
        // style-src 'unsafe-inline' is retained in proxy.ts by design (next/font,
        // react-hot-toast, tenant branding <style>); see proxy.ts buildCsp().
      ],
    }, {
      source: '/api/:path*',
      headers: [{ key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate, private' }, { key: 'CDN-Cache-Control', value: 'no-store' }],
    }, {
      source: '/api/:path*/public/:path*',
      headers: [{ key: 'Cache-Control', value: 'public, max-age=60' }],
    }, {
      source: '/_next/static/:path*',
      headers: process.env.NODE_ENV === 'production'
        ? [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }]
        : [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }],
    }];
  },
};
if (process.env.SENTRY_ORG && process.env.SENTRY_PROJECT && process.env.SENTRY_AUTH_TOKEN) {
  try {
    // `@sentry/nextjs/config`, not `@sentry/nextjs`: every build of 10.x prints a
    // warning that the old path stops working in v11, and this call is what
    // uploads source maps. `hideSourceMaps` was removed in SDK v9 with no
    // replacement — the SDK emits hidden source maps by default now.
    const { withSentryConfig } = await import('@sentry/nextjs/config');
    nextConfig = withSentryConfig(nextConfig, { org: process.env.SENTRY_ORG, project: process.env.SENTRY_PROJECT, authToken: process.env.SENTRY_AUTH_TOKEN, silent: true, widenClientFileUpload: true });
  } catch (e) { console.error('[next.config] Sentry config failed:', e); }
}
// Bundle analyzer for `ANALYZE=true npm run build`
if (process.env.ANALYZE === 'true') {
  const withBundleAnalyzer = (await import('@next/bundle-analyzer')).default({
    enabled: true,
    openAnalyzer: true,
    analyzerMode: 'static',
    reportTitle: 'NuCRM Bundle Analysis',
  });
  nextConfig = withBundleAnalyzer(nextConfig);
}

export default nextConfig;
