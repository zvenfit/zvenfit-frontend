import type { Headers, HttpEvent, HttpResponse } from './types';

const DEFAULT_ORIGINS = ['https://zvenfit.ru', 'https://www.zvenfit.ru', 'https://zvenigorod.zvenfit.ru'];

function headerValue(headers: HttpEvent['headers'], name: string): string {
  if (!headers) {
    return '';
  }

  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());

  return String(entry?.[1] || '').trim();
}

function allowedOrigins(): Set<string> {
  const configured = String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);

  return new Set(configured.length > 0 ? configured : DEFAULT_ORIGINS);
}

function response(statusCode: number, origin: string, body = ''): HttpResponse {
  const headers: Headers = {
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  if (body) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
  }

  return { statusCode, headers, body };
}

function errorResponse(statusCode: number, origin: string, error: string): HttpResponse {
  return response(statusCode, origin, JSON.stringify({ ok: false, error }));
}

// Compatibility endpoint for pages still held in browser or CDN caches.
export async function handler(event: HttpEvent): Promise<HttpResponse> {
  const origin = headerValue(event.headers, 'origin');
  const method = String(event.httpMethod || 'POST').toUpperCase();

  if (!allowedOrigins().has(origin)) {
    return errorResponse(403, '', 'origin_not_allowed');
  }
  if (method !== 'POST' && method !== 'OPTIONS') {
    return errorResponse(405, origin, 'method_not_allowed');
  }

  return response(204, origin);
}
