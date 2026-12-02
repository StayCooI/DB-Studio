import crypto from 'node:crypto';
import process from 'node:process';
import {
  DATA_SERVICE_DEFAULT_HOST,
  DATA_SERVICE_DEFAULT_PORT,
} from '../../shared/localDataContract.ts';
import { resolveDataPaths, type DataPaths } from './paths.ts';

export interface DataServiceConfig {
  httpHost: '127.0.0.1';
  httpPort: number;
  allowedOrigins: Set<string>;
  sessionToken: string;
  paths: DataPaths;
}

export function validateDataServiceHost(rawHost: string | undefined): '127.0.0.1' {
  const host = (rawHost || DATA_SERVICE_DEFAULT_HOST).trim();
  if (host !== '127.0.0.1') {
    throw new Error(
      `Security block: DBSTUDIO_DATA_HOST must stay 127.0.0.1 (got "${host}"). Binding 0.0.0.0 or LAN interfaces is forbidden.`,
    );
  }
  return '127.0.0.1';
}

export function parseDataServicePort(rawPort: string | undefined): number {
  if (!rawPort || !rawPort.trim()) return DATA_SERVICE_DEFAULT_PORT;
  const parsed = Number(rawPort.trim());
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid DBSTUDIO_DATA_PORT: "${rawPort}".`);
  }
  return parsed;
}

export function parseAllowedLocalOrigins(rawOrigins: string | undefined): Set<string> {
  const defaults = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:4173',
    'http://127.0.0.1:4173',
  ];
  const list = (rawOrigins ? rawOrigins.split(',') : defaults)
    .map((item) => item.trim())
    .filter(Boolean);

  const allowed = new Set<string>();
  for (const entry of list) {
    if (entry === '*') {
      throw new Error('Security block: Wildcard "*" in DBSTUDIO_ALLOWED_ORIGINS is forbidden.');
    }
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      throw new Error(`Invalid origin in DBSTUDIO_ALLOWED_ORIGINS: "${entry}".`);
    }
    if (url.protocol !== 'http:') {
      throw new Error(`Security block: Non-http origin "${entry}" is not allowed.`);
    }
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      throw new Error(
        `Security block: Non-loopback origin "${entry}" is forbidden in DBSTUDIO_ALLOWED_ORIGINS.`,
      );
    }
    allowed.add(url.origin);
  }
  return allowed;
}

export function loadDataServiceConfig(
  overrides: {
    env?: Record<string, string | undefined>;
    dataDirOverride?: string;
  } = {},
): DataServiceConfig {
  const env = overrides.env ?? process.env;
  const httpHost = validateDataServiceHost(env.DBSTUDIO_DATA_HOST);
  const httpPort = parseDataServicePort(env.DBSTUDIO_DATA_PORT);
  const allowedOrigins = parseAllowedLocalOrigins(env.DBSTUDIO_ALLOWED_ORIGINS);
  const paths = resolveDataPaths({
    env,
    explicitOverride: overrides.dataDirOverride,
  });
  const sessionToken =
    env.DBSTUDIO_DATA_SESSION_TOKEN?.trim() || crypto.randomBytes(24).toString('hex');

  return {
    httpHost,
    httpPort,
    allowedOrigins,
    sessionToken,
    paths,
  };
}
