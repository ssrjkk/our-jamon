import { NextRequest, NextResponse } from 'next/server';

function catalogImageOrigins(): string[] {
  const origins = new Set<string>();
  const add = (value: string) => {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && !url.username && !url.password) origins.add(url.origin);
    } catch { /* неверный origin не расширяет CSP */ }
  };
  if (process.env.ONEC_API_URL) add(process.env.ONEC_API_URL);
  for (const value of (process.env.ONEC_IMAGE_ORIGINS || '').split(',')) if (value.trim()) add(value.trim());
  return [...origins];
}

export function proxy(_request: NextRequest) {
  if (process.env.NODE_ENV !== 'production') return NextResponse.next();
  const policy = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data:${catalogImageOrigins().map((origin) => ` ${origin}`).join('')}`,
    "font-src 'self' data:",
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join('; ');
  const response = NextResponse.next();
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
