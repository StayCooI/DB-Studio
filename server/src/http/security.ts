import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DataServiceConfig } from '../config.ts';

function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function getHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const raw = headers[name.toLowerCase()];
  if (Array.isArray(raw)) return raw[0];
  return raw;
}

export function isAllowedLoopbackHostHeader(
  rawHost: string | undefined,
  actualPort: number,
): boolean {
  if (!rawHost) return false;
  const normalized = rawHost.trim().toLowerCase();
  const allowed = new Set([
    `127.0.0.1:${actualPort}`,
    `localhost:${actualPort}`,
    '127.0.0.1',
    'localhost',
  ]);
  return allowed.has(normalized);
}

export function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(payload, 'utf8')),
  });
  res.end(payload);
}

export function sendSecurityError(
  res: ServerResponse,
  statusCode: number,
  code: string,
  message: string,
): void {
  sendJson(res, statusCode, {
    error: { code, message },
  });
}

export function applyBaselineSecurityHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
}

/**
 * Enforces strict loopback Host header, origin allowlist (no wildcard CORS),
 * and cross-site request guards against external websites & DNS rebinding.
 * Returns false if the response was already completed (blocked or OPTIONS 204).
 */
export function enforceLocalHttpSecurity(
  req: IncomingMessage,
  res: ServerResponse,
  config: DataServiceConfig,
): boolean {
  applyBaselineSecurityHeaders(res);

  const hostHeader = getHeaderValue(req.headers, 'host');
  const actualPort = req.socket?.localPort || config.httpPort;
  if (!isAllowedLoopbackHostHeader(hostHeader, actualPort)) {
    sendSecurityError(
      res,
      403,
      'HOST_NOT_ALLOWED',
      'Host header không hợp lệ cho Local Data Service.',
    );
    return false;
  }

  const origin = getHeaderValue(req.headers, 'origin');
  const secFetchSite = getHeaderValue(req.headers, 'sec-fetch-site')?.toLowerCase();

  if (origin !== undefined) {
    if (!config.allowedOrigins.has(origin)) {
      sendSecurityError(
        res,
        403,
        'ORIGIN_NOT_ALLOWED',
        `Origin "${origin}" không được phép truy cập dữ liệu học tập cục bộ.`,
      );
      return false;
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, X-DBStudio-Session, X-DBStudio-Client',
    );
    res.setHeader('Access-Control-Max-Age', '600');
  } else if (secFetchSite === 'cross-site') {
    sendSecurityError(
      res,
      403,
      'CROSS_SITE_BLOCKED',
      'Từ chối yêu cầu cross-site không có Origin hợp lệ.',
    );
    return false;
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return false;
  }

  return true;
}

export function requireSessionHandshakeHeaders(
  req: IncomingMessage,
  res: ServerResponse,
): boolean {
  const clientHeader = getHeaderValue(req.headers, 'x-dbstudio-client');
  if (clientHeader !== 'db-studio-web' && clientHeader !== 'db-studio-test') {
    sendSecurityError(
      res,
      403,
      'CLIENT_HEADER_REQUIRED',
      'Yêu cầu khởi tạo phiên phải gửi header X-DBStudio-Client hợp lệ.',
    );
    return false;
  }
  const contentType = getHeaderValue(req.headers, 'content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    sendSecurityError(
      res,
      415,
      'JSON_CONTENT_TYPE_REQUIRED',
      'Yêu cầu khởi tạo phiên phải sử dụng Content-Type: application/json.',
    );
    return false;
  }
  return true;
}

export function requireSessionTokenHeader(
  req: IncomingMessage,
  res: ServerResponse,
  config: DataServiceConfig,
): boolean {
  const token = getHeaderValue(req.headers, 'x-dbstudio-session');
  if (!token || !timingSafeEquals(config.sessionToken, token)) {
    sendSecurityError(
      res,
      401,
      'SESSION_TOKEN_REQUIRED',
      'Thiếu hoặc sai X-DBStudio-Session token.',
    );
    return false;
  }
  return true;
}
