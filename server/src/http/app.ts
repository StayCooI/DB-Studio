import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import type {
  CapabilitiesResponse,
  CreateSandboxRequest,
  ExecuteSqlRequest,
  GradeSqlRequest,
  HealthResponse,
  SessionResponse,
} from '../../../shared/sqlLabContract.ts';
import type { ServerConfig } from '../config.ts';
import { AVAILABLE_DATASETS } from '../datasets/fixtureQlbd.ts';
import { gradeSqlSubmission } from '../grading/gradeSql.ts';
import { GraderInputError } from '../grading/gradingUtils.ts';
import type { MysqlConnectionManager } from '../mysql/connectionManager.ts';
import { RegistryError, type SandboxRegistry } from '../sandbox/sandboxRegistry.ts';
import { sanitizeDatabaseText } from '../sql/errorNormalizer.ts';
import { registerMockExamRoutes } from './mockExamRoutes.ts';
import {
  enforceLocalOriginAndHost,
  getSingleHeader,
  requireJsonAndClientHeaderForSession,
  requireSessionToken,
} from './securityHooks.ts';

export interface AppDependencies {
  config: ServerConfig;
  connectionManager: MysqlConnectionManager;
  sandboxRegistry: SandboxRegistry;
}

const SANDBOX_PARAMS_SCHEMA = {
  type: 'object',
  required: ['id'],
  additionalProperties: false,
  properties: {
    id: {
      type: 'string',
      pattern: '^sbx_[a-f0-9]{24}$',
    },
  },
} as const;

const CREATE_SANDBOX_BODY_SCHEMA = {
  type: 'object',
  required: ['datasetId'],
  additionalProperties: false,
  properties: {
    datasetId: {
      type: 'string',
      minLength: 1,
      maxLength: 64,
      pattern: '^[a-zA-Z0-9_-]+$',
    },
  },
} as const;

const EXECUTE_SQL_BODY_SCHEMA = {
  type: 'object',
  required: ['sql'],
  additionalProperties: false,
  properties: {
    sql: {
      type: 'string',
      minLength: 1,
      maxLength: 262144,
    },
    mode: {
      type: 'string',
      enum: ['auto', 'single', 'script'],
    },
  },
} as const;

const GRADE_SQL_BODY_SCHEMA = {
  type: 'object',
  required: ['questionId', 'sql'],
  additionalProperties: false,
  properties: {
    questionId: {
      type: 'string',
      minLength: 1,
      maxLength: 64,
      pattern: '^[a-zA-Z0-9_-]+$',
    },
    sql: {
      type: 'string',
      minLength: 1,
      maxLength: 262144,
    },
  },
} as const;

function readServerBuildSha(): string | null {
  const fromEnv = process.env.DBSTUDIO_BUILD_SHA?.trim();
  if (fromEnv) return fromEnv;
  const candidates = [
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../build-meta.json'),
    path.resolve(process.cwd(), 'build-meta.json'),
  ];
  for (const candidate of candidates) {
    try {
      const raw = fs.readFileSync(candidate, 'utf8');
      const parsed = JSON.parse(raw) as { buildSha?: unknown };
      if (typeof parsed.buildSha === 'string' && parsed.buildSha.trim()) {
        return parsed.buildSha.trim();
      }
    } catch {
      // Optional in dev mode
    }
  }
  return null;
}

export function buildSqlRunnerApp(deps: AppDependencies): FastifyInstance {
  const { config, connectionManager, sandboxRegistry } = deps;
  const serverBuildSha = readServerBuildSha();

  const app = Fastify({
    logger: false,
    bodyLimit: Math.max(config.limits.maxScriptBytes * 2, 131072),
    ajv: {
      customOptions: {
        removeAdditional: false,
      },
    },
  });

  app.addHook('onRequest', async (request, reply) => {
    await enforceLocalOriginAndHost(request, reply, config);
  });

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof RegistryError || err instanceof GraderInputError) {
      return reply.code(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
        },
      });
    }

    const fastifyErr = err as {
      statusCode?: number;
      code?: string;
      validation?: unknown;
      message?: string;
    };

    if (fastifyErr.validation) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Dữ liệu yêu cầu không hợp lệ theo API schema.',
        },
      });
    }

    const status =
      typeof fastifyErr.statusCode === 'number' && fastifyErr.statusCode >= 400
        ? fastifyErr.statusCode
        : 500;

    return reply.code(status).send({
      error: {
        code: fastifyErr.code || 'INTERNAL_ERROR',
        message:
          status >= 500
            ? 'Lỗi nội bộ trong SQL Runner cục bộ.'
            : sanitizeDatabaseText(fastifyErr.message || 'Yêu cầu không hợp lệ.'),
      },
    });
  });

  app.get('/api/v1/health', async (_request, reply): Promise<HealthResponse> => {
    const health = await connectionManager.checkHealth();
    const readiness = typeof (sandboxRegistry as { getReadinessInfo?: () => { initialized: boolean; freeSlots: number } }).getReadinessInfo === 'function'
      ? (sandboxRegistry as { getReadinessInfo: () => { initialized: boolean; freeSlots: number } }).getReadinessInfo()
      : null;
    const sandboxReady = readiness
      ? health.available && readiness.initialized && readiness.freeSlots > 0
      : health.available;
    const status = health.available ? 'ok' : 'degraded';
    if (!health.available) {
      reply.code(200);
    }
    return {
      status,
      service: 'db-studio-sql-runner',
      apiVersion: 'v1',
      mysqlAvailable: health.available,
      mysqlVersion: health.version,
      activeSandboxes: sandboxRegistry.getActiveCount(),
      quarantinedSlots: sandboxRegistry.getQuarantinedCount(),
      sandboxReady,
      ...(readiness ? { freeSlots: readiness.freeSlots } : {}),
      ...(process.env.DBSTUDIO_INSTANCE_TOKEN ? { instanceToken: process.env.DBSTUDIO_INSTANCE_TOKEN } : {}),
      ...(serverBuildSha ? { buildSha: serverBuildSha } : {}),
      dbPort: config.dbPort,
      timestamp: new Date().toISOString(),
    };
  });

  app.post(
    '/api/v1/session',
    {
      preHandler: async (request, reply) => {
        await requireJsonAndClientHeaderForSession(request, reply);
      },
    },
    async (): Promise<SessionResponse> => {
      return {
        sessionToken: config.sessionToken,
        issuedAt: new Date().toISOString(),
      };
    },
  );

  app.get(
    '/api/v1/capabilities',
    {
      preHandler: async (request, reply) => {
        await requireSessionToken(request, reply, config);
      },
    },
    async (): Promise<CapabilitiesResponse> => {
      const health = await connectionManager.checkHealth();
      return {
        apiVersion: 'v1',
        mysqlVersion: health.version,
        isolationMode: 'dedicated_mysql_instance_per_slot_user',
        datasets: AVAILABLE_DATASETS,
        supportedOperations: [
          'read_query',
          'dml',
          'ddl',
          'view',
          'procedure',
          'trigger',
          'transaction',
        ],
        unsupportedNotice: [
          'Không hỗ trợ USE <db>, CREATE/DROP DATABASE, GRANT/REVOKE, FILE/LOAD DATA, hoặc truy cập schema hệ thống.',
          'Không hỗ trợ SQL Server dialect (TOP, GETDATE, NVARCHAR(MAX)) khi chưa chuẩn hóa sang MySQL 8.4.',
          'Chấm tự động (result_set, schema, state, behavior) chạy độc lập từng câu trên fixture chuẩn; các câu Self-Check và phần sơ đồ ER của câu hỗn hợp (mixed) cần người học tự đánh giá.',
        ],
        limits: config.limits,
      };
    },
  );

  app.post<{ Body: CreateSandboxRequest }>(
    '/api/v1/sandboxes',
    {
      schema: {
        body: CREATE_SANDBOX_BODY_SCHEMA,
      },
      preHandler: async (request, reply) => {
        await requireSessionToken(request, reply, config);
      },
    },
    async (request, reply) => {
      const created = await sandboxRegistry.createSandbox(request.body.datasetId);
      return reply.code(201).send(created);
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/sandboxes/:id/schema',
    {
      schema: {
        params: SANDBOX_PARAMS_SCHEMA,
      },
      preHandler: async (request, reply) => {
        await requireSessionToken(request, reply, config);
      },
    },
    async (request) => {
      const sandboxToken = getSingleHeader(request.headers['x-sandbox-token']);
      return await sandboxRegistry.getSchema(request.params.id, sandboxToken);
    },
  );

  app.post<{ Params: { id: string }; Body: ExecuteSqlRequest }>(
    '/api/v1/sandboxes/:id/execute',
    {
      schema: {
        params: SANDBOX_PARAMS_SCHEMA,
        body: EXECUTE_SQL_BODY_SCHEMA,
      },
      preHandler: async (request, reply) => {
        await requireSessionToken(request, reply, config);
      },
    },
    async (request) => {
      const sandboxToken = getSingleHeader(request.headers['x-sandbox-token']);
      return await sandboxRegistry.executeSql(
        request.params.id,
        sandboxToken,
        request.body.sql,
        request.body.mode ?? 'auto',
      );
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/sandboxes/:id/reset',
    {
      schema: {
        params: SANDBOX_PARAMS_SCHEMA,
      },
      preHandler: async (request, reply) => {
        await requireSessionToken(request, reply, config);
      },
    },
    async (request) => {
      const sandboxToken = getSingleHeader(request.headers['x-sandbox-token']);
      return await sandboxRegistry.resetSandbox(request.params.id, sandboxToken);
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/sandboxes/:id',
    {
      schema: {
        params: SANDBOX_PARAMS_SCHEMA,
      },
      preHandler: async (request, reply) => {
        await requireSessionToken(request, reply, config);
      },
    },
    async (request) => {
      const sandboxToken = getSingleHeader(request.headers['x-sandbox-token']);
      return await sandboxRegistry.deleteSandbox(request.params.id, sandboxToken);
    },
  );

  app.post<{ Body: GradeSqlRequest }>(
    '/api/v1/sql/grade',
    {
      schema: {
        body: GRADE_SQL_BODY_SCHEMA,
      },
      preHandler: async (request, reply) => {
        await requireSessionToken(request, reply, config);
      },
    },
    async (request) => {
      return await gradeSqlSubmission({
        questionId: request.body.questionId,
        sql: request.body.sql,
        config,
        sandboxRegistry,
      });
    },
  );

  registerMockExamRoutes(app, config, sandboxRegistry);
  return app;
}
