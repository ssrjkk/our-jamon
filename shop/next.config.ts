import type { NextConfig } from "next";

// В dev политика не отдаётся: React в development требует eval(), а HMR стучится в ws:// —
// замер в браузере поймал «eval() is not supported» и мёртвый hmr-чанк. Покупателя это не касается.
function securityHeaders() {
  return [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
  ];
}

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  outputFileTracingExcludes: { '/*': ['./data/**/*', './test-results/**/*', '.env*'] },
  cacheComponents: true,
  partialPrefetching: true,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders() }];
  },
};

export default nextConfig;
