import fs from 'node:fs';
import http, { type HttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import process from 'node:process';
import {
  APP_VERSION,
  type DataServiceHealthResponse,
  type DataSessionResponse,
} from '../../../shared/localDataContract.ts';
import { checkGitHubUpdates } from '../../../shared/updateChecker.ts';
import { BackupValidationError } from '../backupUtils.ts';
import type { DataServiceConfig } from '../config.ts';
import { ensurePrivatePermissions } from '../paths.ts';
import { RepoError, type LearningDataRepository } from '../repository.ts';
import {
  BULK_BODY_LIMIT_BYTES,
  PayloadValidationError,
  STANDARD_BODY_LIMIT_BYTES,
  loadKnownContentIds,
  readJsonBody,
  validateBackupImportRequest,
  validateBackupPreviewRequest,
  validateClaimMockExamRequest,
  validateMigrationRequest,
  validatePreferenceRequest,
  validateRecordAttemptRequest,
  validateRecordMistakeRequest,
  validateResetRequest,
  validateSaveLessonRequest,
  validateSaveMockExamRequest,
  validateSaveSqlDraftRequest,
  validateSaveTheoryDraftRequest,
  validateUpdateMistakeRequest,
} from '../validation.ts';
import {
  enforceLocalHttpSecurity,
  requireSessionHandshakeHeaders,
  requireSessionTokenHeader,
  sendJson,
  sendSecurityError,
} from './security.ts';

export interface DataServiceApp {
  server: HttpServer;
  listen: () => Promise<{ host: string; port: number }>;
  close: () => Promise<void>;
}

function appendServiceLog(logsDir: string, platform: string, line: string): void {
  try {
    if (!fs.existsSync(logsDir)) {
      fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 });
    }
    const logPath = path.join(logsDir, 'data-service.log');
    const entry = `[${new Date().toISOString()}] ${line}\n`;
    const existing = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
    const combined = `${existing}${entry}`.slice(-256 * 1024);
    fs.writeFileSync(logPath, combined, { encoding: 'utf8', mode: 0o600 });
    ensurePrivatePermissions(logPath, 0o600, platform);
  } catch {
    // Non-fatal logging failure
  }
}

function decodeRouteParam(raw: string): string {
  try {
    const decoded = decodeURIComponent(raw);
    if (!decoded || decoded.length > 200 || /[\\/\0]/.test(decoded) || decoded.includes('..')) {
      throw new PayloadValidationError(400, 'INVALID_PARAM', 'Tham số đường dẫn không hợp lệ.');
    }
    return decoded;
  } catch (err) {
    if (err instanceof PayloadValidationError) throw err;
    throw new PayloadValidationError(400, 'INVALID_PARAM', 'Không giải mã được tham số URL.');
  }
}

export function buildDataServiceServer(
  config: DataServiceConfig,
  repository: LearningDataRepository,
): DataServiceApp {
  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    if (!enforceLocalHttpSecurity(req, res, config)) {
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    const rawUrl = req.url || '/';
    let pathname: string;
    try {
      pathname = new URL(rawUrl, `http://${config.httpHost}:${config.httpPort}`).pathname;
    } catch {
      sendSecurityError(res, 400, 'INVALID_URL', 'URL yêu cầu không hợp lệ.');
      return;
    }

    // 1. Unauthenticated health endpoint (never exposes file paths, tokens, or user data)
    if (method === 'GET' && pathname === '/api/data/v1/health') {
      const health: DataServiceHealthResponse = {
        status: repository.schemaStatus === 'ready' ? 'ok' : 'schema_unsupported',
        service: 'db-studio-local-data-service',
        apiVersion: 'v1',
        schemaVersion: repository.schemaVersion,
        supportedSchemaVersion: repository.supportedSchemaVersion,
        schemaStatus: repository.schemaStatus,
        message: repository.schemaMessage,
        timestamp: new Date().toISOString(),
      };
      sendJson(res, 200, health);
      return;
    }

    // 2. Session token exchange (loopback Origin + X-DBStudio-Client + JSON)
    if (method === 'POST' && pathname === '/api/data/v1/session') {
      if (!requireSessionHandshakeHeaders(req, res)) return;
      await readJsonBody(req, STANDARD_BODY_LIMIT_BYTES);
      const body: DataSessionResponse = {
        sessionToken: config.sessionToken,
        issuedAt: new Date().toISOString(),
      };
      sendJson(res, 200, body);
      return;
    }

    // All remaining endpoints require valid session token
    if (!requireSessionTokenHeader(req, res, config)) {
      return;
    }

    if (method === 'GET' && pathname === '/api/data/v1/bootstrap') {
      sendJson(res, 200, repository.getBootstrap());
      return;
    }

    if (method === 'GET' && pathname === '/api/data/v1/updates/check') {
      const updateResult = await checkGitHubUpdates({
        currentVersion: APP_VERSION,
        platform: config.paths.platform,
        arch: process.arch,
        repoSlug: config.updateRepoSlug,
        apiUrlOverride: config.updateApiUrl,
        timeoutMs: 3500,
      });
      sendJson(res, 200, updateResult);
      return;
    }

    if (method === 'PUT' && pathname.startsWith('/api/data/v1/preferences/')) {
      const key = decodeRouteParam(pathname.slice('/api/data/v1/preferences/'.length));
      const raw = await readJsonBody(req, STANDARD_BODY_LIMIT_BYTES);
      const body = validatePreferenceRequest(raw);
      sendJson(
        res,
        200,
        repository.savePreference(
          key,
          body.value,
          body.expectedRevision,
          body.force,
          body.expectedDatasetEpoch,
          body.forceEpoch,
        ),
      );
      return;
    }

    if (method === 'PUT' && pathname.startsWith('/api/data/v1/drafts/theory/')) {
      const questionId = decodeRouteParam(pathname.slice('/api/data/v1/drafts/theory/'.length));
      const raw = await readJsonBody(req, STANDARD_BODY_LIMIT_BYTES);
      const body = validateSaveTheoryDraftRequest(raw, questionId);
      sendJson(
        res,
        200,
        repository.saveTheoryDraft(
          body.item,
          body.expectedRevision,
          body.force,
          body.expectedDatasetEpoch,
          body.forceEpoch,
        ),
      );
      return;
    }

    if (method === 'PUT' && pathname.startsWith('/api/data/v1/drafts/sql/')) {
      const questionId = decodeRouteParam(pathname.slice('/api/data/v1/drafts/sql/'.length));
      const raw = await readJsonBody(req, STANDARD_BODY_LIMIT_BYTES);
      const body = validateSaveSqlDraftRequest(raw, questionId);
      sendJson(
        res,
        200,
        repository.saveSqlDraft(
          body.item,
          body.expectedRevision,
          body.force,
          body.expectedDatasetEpoch,
          body.forceEpoch,
        ),
      );
      return;
    }

    if (method === 'POST' && pathname === '/api/data/v1/attempts') {
      const raw = await readJsonBody(req, STANDARD_BODY_LIMIT_BYTES);
      const body = validateRecordAttemptRequest(raw);
      sendJson(res, 200, repository.recordAttempt(body));
      return;
    }

    if (method === 'POST' && pathname === '/api/data/v1/mistakes/record') {
      const raw = await readJsonBody(req, STANDARD_BODY_LIMIT_BYTES);
      const body = validateRecordMistakeRequest(raw);
      sendJson(res, 200, repository.recordMistakeAttempt(body));
      return;
    }

    if (method === 'PUT' && pathname.startsWith('/api/data/v1/mistakes/')) {
      const questionId = decodeRouteParam(pathname.slice('/api/data/v1/mistakes/'.length));
      const raw = await readJsonBody(req, STANDARD_BODY_LIMIT_BYTES);
      const body = validateUpdateMistakeRequest(raw, questionId);
      sendJson(
        res,
        200,
        repository.updateMistakeMeta(
          body.item,
          body.expectedRevision,
          body.force,
          body.expectedDatasetEpoch,
          body.forceEpoch,
        ),
      );
      return;
    }

    if (method === 'PUT' && pathname.startsWith('/api/data/v1/lessons/')) {
      const articleId = decodeRouteParam(pathname.slice('/api/data/v1/lessons/'.length));
      const raw = await readJsonBody(req, STANDARD_BODY_LIMIT_BYTES);
      const body = validateSaveLessonRequest(raw, articleId);
      sendJson(
        res,
        200,
        repository.saveLessonProgress(
          body.item,
          body.expectedRevision,
          body.force,
          body.expectedDatasetEpoch,
          body.forceEpoch,
        ),
      );
      return;
    }

    if (method === 'POST' && pathname.startsWith('/api/data/v1/mock-exams/') && pathname.endsWith('/claim')) {
      const sessionId = decodeRouteParam(
        pathname.slice('/api/data/v1/mock-exams/'.length, -'/claim'.length),
      );
      const raw = await readJsonBody(req, STANDARD_BODY_LIMIT_BYTES);
      const body = validateClaimMockExamRequest(raw);
      sendJson(
        res,
        200,
        repository.claimMockExamSession(
          sessionId,
          body.clientId,
          body.expectedRevision,
          body.expectedDatasetEpoch,
          body.forceEpoch,
        ),
      );
      return;
    }

    if (method === 'PUT' && pathname.startsWith('/api/data/v1/mock-exams/')) {
      const sessionId = decodeRouteParam(pathname.slice('/api/data/v1/mock-exams/'.length));
      const raw = await readJsonBody(req, STANDARD_BODY_LIMIT_BYTES);
      const body = validateSaveMockExamRequest(raw, sessionId);
      sendJson(
        res,
        200,
        repository.saveMockExamSession(
          body.session,
          body.clientId,
          body.expectedRevision,
          body.force,
          body.expectedDatasetEpoch,
          body.forceEpoch,
        ),
      );
      return;
    }

    if (method === 'POST' && pathname === '/api/data/v1/migrate/indexeddb') {
      const raw = await readJsonBody(req, BULK_BODY_LIMIT_BYTES);
      const body = validateMigrationRequest(raw);
      const result = await repository.migrateFromIndexedDb(body);
      appendServiceLog(
        config.paths.logsDir,
        config.paths.platform,
        `IndexedDB migration ${result.alreadyMigrated ? 'cached' : 'completed'} (${result.receiptId})`,
      );
      sendJson(res, 200, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/data/v1/backup/export') {
      await readJsonBody(req, STANDARD_BODY_LIMIT_BYTES);
      const result = repository.exportBackup();
      appendServiceLog(
        config.paths.logsDir,
        config.paths.platform,
        `Backup exported (${result.savedBackupFile})`,
      );
      sendJson(res, 200, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/data/v1/backup/preview') {
      const raw = await readJsonBody(req, BULK_BODY_LIMIT_BYTES);
      const body = validateBackupPreviewRequest(raw);
      const known = body.knownIds ?? loadKnownContentIds();
      sendJson(res, 200, repository.previewBackup(body.envelope, known));
      return;
    }

    if (method === 'POST' && pathname === '/api/data/v1/backup/import') {
      const raw = await readJsonBody(req, BULK_BODY_LIMIT_BYTES);
      const body = validateBackupImportRequest(raw);
      const known = loadKnownContentIds();
      const result = await repository.importBackup(body, known);
      appendServiceLog(
        config.paths.logsDir,
        config.paths.platform,
        `Backup imported mode=${result.mode} preservedUnknown=${result.preservedUnknownIdsCount}`,
      );
      sendJson(res, 200, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/data/v1/reset') {
      const raw = await readJsonBody(req, STANDARD_BODY_LIMIT_BYTES);
      const body = validateResetRequest(raw);
      const result = await repository.resetAllData(body);
      appendServiceLog(
        config.paths.logsDir,
        config.paths.platform,
        `User data reset (backup=${result.backupCreated ?? 'none'}, idempotent=${Boolean(result.alreadyCommitted)})`,
      );
      sendJson(res, 200, result);
      return;
    }

    sendSecurityError(res, 404, 'NOT_FOUND', 'Endpoint không tồn tại trên Local Data Service.');
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (err instanceof PayloadValidationError) {
        sendJson(res, err.statusCode, {
          error: { code: err.code, message: err.message },
        });
        return;
      }
      if (err instanceof BackupValidationError) {
        sendJson(res, 400, {
          error: { code: err.code, message: err.message },
        });
        return;
      }
      if (err instanceof RepoError) {
        sendJson(res, err.statusCode, {
          error: {
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          },
        });
        return;
      }

      appendServiceLog(
        config.paths.logsDir,
        config.paths.platform,
        `Internal error on ${req.method ?? 'GET'} ${req.url ?? '/'}: ${
          err instanceof Error ? err.message : 'unknown'
        }`,
      );
      sendJson(res, 500, {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Lỗi nội bộ trong Local Data Service.',
        },
      });
    });
  });

  return {
    server,
    listen: () =>
      new Promise((resolve, reject) => {
        const onError = (err: Error) => {
          server.removeListener('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          const addr = server.address();
          if (addr && typeof addr === 'object') {
            resolve({ host: addr.address, port: addr.port });
          } else {
            resolve({ host: config.httpHost, port: config.httpPort });
          }
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(config.httpPort, config.httpHost);
      }),
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
        server.closeAllConnections?.();
      }),
  };
}
