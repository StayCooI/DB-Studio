import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSafeMysqlDir, canonicalLocalDir, statWithoutLink } from './mysql/instanceIdentity.ts';
import { DEFAULT_RESOURCE_LIMITS, parseBoundedInt, type ResourceLimits } from './limits.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

const FORBIDDEN_DB_USERS = new Set([
  'root',
  'admin',
  'administrator',
  'mysql.sys',
  'mysql.session',
  'mysql.infoschema',
  'debian-sys-maint',
]);

export interface ServerConfig {
  httpHost: '127.0.0.1';
  httpPort: number;
  allowedOrigins: Set<string>;
  sessionToken: string;
  dbHost: '127.0.0.1';
  dbPort: number;
  dbLocalDir: string;
  dbSslCaPath: string;
  provisionerUser: string;
  provisionerPassword: string;
  slotsFilePath: string;
  instanceFilePath: string;
  activeManifestPath: string;
  instanceLockPath: string;
  limits: ResourceLimits;
}

export function loadDotEnvFile(envPath: string): Record<string, string> {
  if (!fs.existsSync(envPath)) return {};
  const result: Record<string, string> = {};
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

export function validateBindHost(rawHost: string | undefined): '127.0.0.1' {
  const host = (rawHost || '127.0.0.1').trim();
  if (host !== '127.0.0.1') {
    throw new Error(
      `Security block: SQL_RUNNER_HOST must be 127.0.0.1 (got "${host}"). Binding 0.0.0.0 or public hosts is forbidden.`,
    );
  }
  return '127.0.0.1';
}

export function validateDbHost(rawHost: string | undefined): '127.0.0.1' {
  const host = (rawHost || '127.0.0.1').trim();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error(
      `Security block: DB_HOST must stay local (got "${host}"). Remote DB hosts are forbidden.`,
    );
  }
  return '127.0.0.1';
}

export function validateProvisionerUser(rawUser: string | undefined): string {
  const user = (rawUser || 'dbstudio_prov').trim();
  if (!user || FORBIDDEN_DB_USERS.has(user.toLowerCase())) {
    throw new Error(
      `Security block: DB_PROVISIONER_USER "${user}" is forbidden. Root/system MySQL accounts are hard-blocked.`,
    );
  }
  if (!/^[a-zA-Z0-9_]{3,32}$/.test(user)) {
    throw new Error(`Invalid DB_PROVISIONER_USER identifier "${user}".`);
  }
  return user;
}

export function validateDbPort(rawPort: string | undefined): number {
  const port = parseBoundedInt(rawPort, 33070, 1024, 65535, 'DB_PORT');
  if (port === 3306 || port === 33060) {
    throw new Error(
      `Security block: DB_PORT=${port} is hard-blocked to prevent connecting to user's main MySQL instance.`,
    );
  }
  return port;
}

export function parseAllowedOrigins(rawOrigins: string | undefined): Set<string> {
  const defaults = [
    'http://127.0.0.1:5173',
    'http://localhost:5173',
    'http://127.0.0.1:5174',
    'http://localhost:5174',
    'http://127.0.0.1:4173',
    'http://localhost:4173',
  ];
  const entries = (rawOrigins ? rawOrigins.split(',') : defaults)
    .map((item) => item.trim())
    .filter(Boolean);

  const valid = new Set<string>();
  for (const origin of entries) {
    if (origin === '*') {
      throw new Error('Security block: Wildcard "*" in SQL_RUNNER_ALLOWED_ORIGINS is forbidden.');
    }
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new Error(`Invalid origin in SQL_RUNNER_ALLOWED_ORIGINS: "${origin}".`);
    }
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      throw new Error(
        `Security block: Non-local origin "${origin}" is not allowed in SQL_RUNNER_ALLOWED_ORIGINS.`,
      );
    }
    valid.add(url.origin);
  }
  return valid;
}

export function loadServerConfig(envOverrides: Record<string, string | undefined> = {}): ServerConfig {
  const release = process.env.DBSTUDIO_RELEASE === '1';
  const dotEnv = release ? {} : loadDotEnvFile(path.join(REPO_ROOT, '.env'));
  const readEnv = (key: string): string | undefined =>
    envOverrides[key] ?? process.env[key] ?? dotEnv[key];

  const httpHost = validateBindHost(readEnv('SQL_RUNNER_HOST'));
  const httpPort = parseBoundedInt(readEnv('SQL_RUNNER_PORT'), 3100, 1024, 65535, 'SQL_RUNNER_PORT');
  const allowedOrigins = parseAllowedOrigins(readEnv('SQL_RUNNER_ALLOWED_ORIGINS'));

  const dbHost = validateDbHost(readEnv('DB_HOST'));
  const dbPort = validateDbPort(readEnv('DB_PORT'));
  const requestedDir = path.resolve(REPO_ROOT, readEnv('DB_LOCAL_DIR') || '.local-mysql');
  const dbLocalDir = canonicalLocalDir(requestedDir);
  const relocated = Boolean(envOverrides.DB_LOCAL_DIR ?? process.env.DB_LOCAL_DIR) &&
    requestedDir !== path.resolve(REPO_ROOT, dotEnv.DB_LOCAL_DIR || '.local-mysql');
  const readLocalPathEnv = (key: string, defaultRelToLocalDir: string): string => {
    const val = release ? undefined : envOverrides[key] ?? process.env[key] ?? (relocated ? undefined : dotEnv[key]);
    return path.resolve(REPO_ROOT, val || path.join(dbLocalDir, defaultRelToLocalDir));
  };

  assertSafeMysqlDir(dbLocalDir);
  const credentialFile = path.join(dbLocalDir, 'provisioner.env');
  const localCredentials = statWithoutLink(credentialFile)?.isFile() ? loadDotEnvFile(credentialFile) : {};
  const legacyCredentials = release && process.platform !== 'win32' && !localCredentials.DB_PROVISIONER_PASSWORD
    ? loadDotEnvFile(path.join(REPO_ROOT, '.env')) : {};
  const dbSslCaPath = readLocalPathEnv('DB_SSL_CA_PATH', path.join('data', 'ca.pem'));
  const provisionerUser = validateProvisionerUser(localCredentials.DB_PROVISIONER_USER ??
    (release ? legacyCredentials.DB_PROVISIONER_USER : readEnv('DB_PROVISIONER_USER')));
  const provisionerPassword = localCredentials.DB_PROVISIONER_PASSWORD ??
    (release ? legacyCredentials.DB_PROVISIONER_PASSWORD : readEnv('DB_PROVISIONER_PASSWORD')) ?? '';
  const slotsFilePath = readLocalPathEnv('DB_SLOTS_FILE', 'sandbox-slots.json');
  const instanceFilePath = path.resolve(dbLocalDir, 'instance.json');
  const activeManifestPath = readLocalPathEnv('DB_ACTIVE_MANIFEST', 'active-sandboxes.json');
  const instanceLockPath = readLocalPathEnv('DB_INSTANCE_LOCK_PATH', 'runner.lock.json');

  const sessionToken =
    readEnv('DBSTUDIO_LOCAL_TOKEN')?.trim() || crypto.randomBytes(24).toString('hex');

  const limits: ResourceLimits = {
    maxInputBytes: parseBoundedInt(
      readEnv('SQL_MAX_INPUT_BYTES'),
      DEFAULT_RESOURCE_LIMITS.maxInputBytes,
      256,
      1024 * 1024,
      'SQL_MAX_INPUT_BYTES',
    ),
    maxScriptBytes: parseBoundedInt(
      readEnv('SQL_MAX_SCRIPT_BYTES'),
      DEFAULT_RESOURCE_LIMITS.maxScriptBytes,
      256,
      2 * 1024 * 1024,
      'SQL_MAX_SCRIPT_BYTES',
    ),
    maxStatements: parseBoundedInt(
      readEnv('SQL_MAX_STATEMENTS'),
      DEFAULT_RESOURCE_LIMITS.maxStatements,
      1,
      200,
      'SQL_MAX_STATEMENTS',
    ),
    queryTimeoutMs: parseBoundedInt(
      readEnv('SQL_QUERY_TIMEOUT_MS'),
      DEFAULT_RESOURCE_LIMITS.queryTimeoutMs,
      200,
      30000,
      'SQL_QUERY_TIMEOUT_MS',
    ),
    maxScriptDurationMs: parseBoundedInt(
      readEnv('SQL_MAX_SCRIPT_DURATION_MS'),
      DEFAULT_RESOURCE_LIMITS.maxScriptDurationMs,
      500,
      120000,
      'SQL_MAX_SCRIPT_DURATION_MS',
    ),
    lockWaitTimeoutSec: parseBoundedInt(
      readEnv('SQL_LOCK_WAIT_TIMEOUT_SEC'),
      DEFAULT_RESOURCE_LIMITS.lockWaitTimeoutSec,
      1,
      15,
      'SQL_LOCK_WAIT_TIMEOUT_SEC',
    ),
    maxRows: parseBoundedInt(
      readEnv('SQL_MAX_ROWS'),
      DEFAULT_RESOURCE_LIMITS.maxRows,
      1,
      5000,
      'SQL_MAX_ROWS',
    ),
    maxResponseBytes: parseBoundedInt(
      readEnv('SQL_MAX_RESPONSE_BYTES'),
      DEFAULT_RESOURCE_LIMITS.maxResponseBytes,
      4096,
      10 * 1024 * 1024,
      'SQL_MAX_RESPONSE_BYTES',
    ),
    maxConcurrentSandboxes: parseBoundedInt(
      readEnv('SANDBOX_MAX_CONCURRENT'),
      DEFAULT_RESOURCE_LIMITS.maxConcurrentSandboxes,
      1,
      24,
      'SANDBOX_MAX_CONCURRENT',
    ),
    maxConcurrentExecutions: parseBoundedInt(
      readEnv('API_MAX_CONCURRENT_EXECUTIONS'),
      DEFAULT_RESOURCE_LIMITS.maxConcurrentExecutions,
      1,
      16,
      'API_MAX_CONCURRENT_EXECUTIONS',
    ),
    sandboxTtlMs: parseBoundedInt(
      readEnv('SANDBOX_TTL_MS'),
      DEFAULT_RESOURCE_LIMITS.sandboxTtlMs,
      1000,
      24 * 60 * 60 * 1000,
      'SANDBOX_TTL_MS',
    ),
  };

  return {
    httpHost,
    httpPort,
    allowedOrigins,
    sessionToken,
    dbHost,
    dbPort,
    dbLocalDir,
    dbSslCaPath,
    provisionerUser,
    provisionerPassword,
    slotsFilePath,
    instanceFilePath,
    activeManifestPath,
    instanceLockPath,
    limits,
  };
}
