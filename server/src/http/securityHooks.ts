import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ServerConfig } from '../config.ts';

function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isAllowedHostHeader(
  rawHost: string | undefined,
  expectedPort: number,
): boolean {
  if (!rawHost) return false;
  const normalized = rawHost.trim().toLowerCase();
  const allowedHosts = new Set([
    `127.0.0.1:${expectedPort}`,
    `localhost:${expectedPort}`,
    '127.0.0.1',
    'localhost',
  ]);
  return allowedHosts.has(normalized);
}

export function getSingleHeader(
  value: string | string[] | undefined,
): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export async function enforceLocalOriginAndHost(
  request: FastifyRequest,
  reply: FastifyReply,
  config: ServerConfig,
): Promise<void> {
  const hostHeader = getSingleHeader(request.headers.host);
  const actualPort = request.socket?.localPort || config.httpPort;
  if (!isAllowedHostHeader(hostHeader, actualPort)) {
    return reply.code(403).send({
      error: {
        code: 'HOST_NOT_ALLOWED',
        message: 'Host header không hợp lệ cho local runner.',
      },
    });
  }

  const secFetchSite = getSingleHeader(request.headers['sec-fetch-site']);
  if (secFetchSite && secFetchSite.toLowerCase() === 'cross-site') {
    return reply.code(403).send({
      error: {
        code: 'CROSS_SITE_BLOCKED',
        message: 'Từ chối yêu cầu cross-site tới SQL Runner cục bộ.',
      },
    });
  }

  const origin = getSingleHeader(request.headers.origin);
  if (origin !== undefined) {
    if (!config.allowedOrigins.has(origin)) {
      return reply.code(403).send({
        error: {
          code: 'ORIGIN_NOT_ALLOWED',
          message: `Origin "${origin}" không nằm trong danh sách local frontend được phép.`,
        },
      });
    }

    reply.header('Access-Control-Allow-Origin', origin);
    reply.header('Vary', 'Origin');
    reply.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    reply.header(
      'Access-Control-Allow-Headers',
      'Content-Type, X-DBStudio-Session, X-Sandbox-Token, X-DBStudio-Client',
    );
    reply.header('Access-Control-Max-Age', '600');
  }

  if (request.method === 'OPTIONS') {
    return reply.code(204).send();
  }
}

export async function requireSessionToken(
  request: FastifyRequest,
  reply: FastifyReply,
  config: ServerConfig,
): Promise<void> {
  const provided = getSingleHeader(request.headers['x-dbstudio-session']);
  if (!provided || !timingSafeEquals(config.sessionToken, provided)) {
    return reply.code(401).send({
      error: {
        code: 'SESSION_TOKEN_REQUIRED',
        message: 'Thiếu hoặc sai X-DBStudio-Session token.',
      },
    });
  }
}

export async function requireJsonAndClientHeaderForSession(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const clientHeader = getSingleHeader(request.headers['x-dbstudio-client']);
  if (
    clientHeader !== 'db-studio-web' &&
    clientHeader !== 'db-studio-test' &&
    clientHeader !== 'db-studio-setup'
  ) {
    return reply.code(403).send({
      error: {
        code: 'CLIENT_HEADER_REQUIRED',
        message: 'Yêu cầu khởi tạo phiên phải gửi header X-DBStudio-Client hợp lệ.',
      },
    });
  }
}
