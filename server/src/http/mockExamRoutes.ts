import type { FastifyInstance } from 'fastify';
import type {
  CreateSandboxResponse,
  ExecuteMockExamSqlRequest,
  ExamGradeQuestionRequest,
  MockExamDeadlineRequest,
  MockExamSandboxRequest,
} from '../../../shared/sqlLabContract.ts';
import type { ServerConfig } from '../config.ts';
import { MOCK_EXAM_DATASETS_BY_ID } from '../datasets/mockExamDatasets.ts';
import { RegistryError, type SandboxRegistry } from '../sandbox/sandboxRegistry.ts';
import { gradeExamQuestion } from '../grading/gradeExamQuestion.ts';
import { requireSessionToken } from './securityHooks.ts';

type SessionParams = { sessionId: string };
type DatasetParams = SessionParams & { datasetId: string };

interface ExamEnvironment {
  allocation: Promise<CreateSandboxResponse>;
  reset?: Promise<unknown>;
}

interface ExamSession {
  deadlineAt: number;
  environments: Map<string, ExamEnvironment>;
  timer?: ReturnType<typeof setTimeout>;
  closed: boolean;
  closing?: Promise<void>;
}

const sessionId = { type: 'string', pattern: '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' } as const;
const datasetId = { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,64}$' } as const;
const sandboxId = { type: 'string', pattern: '^sbx_[a-f0-9]{24}$' } as const;
const sessionParams = { type: 'object', required: ['sessionId'], properties: { sessionId } } as const;
const datasetParams = {
  type: 'object', required: ['sessionId', 'datasetId'], properties: { sessionId, datasetId },
} as const;
const deadlineBody = {
  type: 'object', required: ['deadlineAt'], additionalProperties: false,
  properties: { deadlineAt: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
} as const;
const maxRemainingTime = 24 * 60 * 60 * 1000;

function environmentMissing() {
  return new RegistryError(404, 'MOCK_SANDBOX_MISSING', 'Môi trường thi chưa được khởi tạo hoặc MySQL đã mất trạng thái.');
}

function sandboxGone(error: unknown) {
  return error instanceof RegistryError && ['SANDBOX_NOT_FOUND', 'SANDBOX_EXPIRED'].includes(error.code);
}

export function registerMockExamRoutes(app: FastifyInstance, config: ServerConfig, registry: SandboxRegistry) {
  // The client keeps its local exam UUID. Only the Runner holds the slot credentials.
  const sessions = new Map<string, ExamSession>();
  const examPath = '/api/v1/mock-exams/:sessionId';
  const envPath = `${examPath}/sandboxes/:datasetId`;

  const grading = new Set<string>();
  let shuttingDown = false;

  const schedule = (exam: ExamSession, callback: () => void, delay: number) => {
    clearTimeout(exam.timer);
    exam.timer = setTimeout(callback, delay);
    exam.timer.unref();
  };

  const close = (id: string, exam: ExamSession): Promise<void> => {
    if (exam.closing) return exam.closing;
    if (exam.closed && exam.environments.size === 0) return Promise.resolve();
    exam.closed = true;
    const retire = () => {
      if (!shuttingDown) schedule(exam, () => {
        if (grading.has(id)) retire();
        else sessions.delete(id);
      }, Math.max(60_000, exam.deadlineAt + 60_000 - Date.now()));
    };
    const reclaim = async () => {
      const targets = Array.from(exam.environments);
      const results = await Promise.allSettled(targets.map(async ([, env]) => {
        const sandbox = await env.allocation.catch(() => null);
        if (!sandbox) return;
        await env.reset?.catch(() => undefined);
        await registry.reclaimMockExamSandbox(sandbox.sandboxId, sandbox.sandboxToken);
      }));
      results.forEach((result, index) => {
        const [dataset, env] = targets[index];
        if (result.status === 'fulfilled') {
          if (exam.environments.get(dataset) === env) exam.environments.delete(dataset);
        } else {
          const code = result.reason instanceof RegistryError ? result.reason.code : 'INTERNAL_ERROR';
          console.warn('Mock Exam sandbox cleanup deferred', { sessionId: id, datasetId: dataset, code });
        }
      });
      if (exam.environments.size > 0) {
        if (!shuttingDown) schedule(exam, closeInBackground, 5_000);
        throw new RegistryError(503, 'MOCK_CLEANUP_PENDING', 'Môi trường thi đang được thu hồi. Hãy thử lại sau ít giây.');
      }
      retire();
    };
    const closeInBackground = () => { void close(id, exam).catch(() => undefined); };
    exam.closing = reclaim().finally(() => { delete exam.closing; });
    return exam.closing;
  };

  const register = (id: string, deadlineAt: number) => {
    const existing = sessions.get(id);
    if (existing) {
      if (existing.deadlineAt !== deadlineAt) {
        throw new RegistryError(409, 'MOCK_DEADLINE_MISMATCH', 'Deadline của phiên thi đã được thiết lập.');
      }
      return existing;
    }
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0 || remaining > maxRemainingTime) {
      throw new RegistryError(410, 'MOCK_EXAM_CLOSED', 'Deadline của phiên thi đã qua hoặc không hợp lệ.');
    }
    const timer = setTimeout(() => {
      const exam = sessions.get(id);
      if (exam) void close(id, exam).catch(() => undefined);
    }, remaining);
    timer.unref();
    const exam: ExamSession = { deadlineAt, environments: new Map(), timer, closed: false };
    sessions.set(id, exam);
    return exam;
  };

  const requireActive = (id: string, exam: ExamSession) => {
    if (exam.closed || Date.now() >= exam.deadlineAt) {
      void close(id, exam).catch(() => undefined);
      throw new RegistryError(410, 'MOCK_EXAM_CLOSED', 'Phiên thi đã nộp hoặc hết giờ.');
    }
  };

  const withEnvironment = async <T>(
    params: DatasetParams,
    action: (sandbox: CreateSandboxResponse, env: ExamEnvironment) => Promise<T>,
    expectedId?: string,
  ) => {
    const exam = sessions.get(params.sessionId);
    if (!exam) throw environmentMissing();
    requireActive(params.sessionId, exam);
    const env = exam.environments.get(params.datasetId);
    if (!env) throw environmentMissing();
    const sandbox = await env.allocation;
    requireActive(params.sessionId, exam);
    if (expectedId && expectedId !== sandbox.sandboxId) throw environmentMissing();
    try {
      const result = await action(sandbox, env);
      requireActive(params.sessionId, exam);
      return result;
    } catch (error) {
      requireActive(params.sessionId, exam);
      if (sandboxGone(error) && exam.environments.get(params.datasetId) === env) {
        exam.environments.delete(params.datasetId);
      }
      throw error;
    }
  };

  const readSchema = (sandbox: CreateSandboxResponse) => registry.getSchema(sandbox.sandboxId, sandbox.sandboxToken);

  app.register(async (routes) => {
    routes.addHook('preHandler', async (request, reply) => requireSessionToken(request, reply, config));
    routes.addHook('onClose', async () => {
      shuttingDown = true;
      for (const exam of sessions.values()) clearTimeout(exam.timer);
      await Promise.allSettled(Array.from(sessions, ([id, exam]) => close(id, exam)));
      sessions.clear();
    });

    routes.post<{ Params: DatasetParams; Body: MockExamDeadlineRequest }>(
      envPath, { schema: { params: datasetParams, body: deadlineBody } },
      async ({ params, body }, reply) => {
        if (!Object.hasOwn(MOCK_EXAM_DATASETS_BY_ID, params.datasetId)) {
          throw new RegistryError(400, 'UNKNOWN_DATASET', 'Dataset chưa được hỗ trợ.');
        }
        const exam = register(params.sessionId, body.deadlineAt);
        requireActive(params.sessionId, exam);
        if (!exam.environments.has(params.datasetId)) {
          const dataset = MOCK_EXAM_DATASETS_BY_ID[params.datasetId];
          const allocation = registry.createSandbox(dataset.id, dataset).catch((error: unknown) => {
            exam.environments.delete(params.datasetId);
            throw error;
          });
          exam.environments.set(params.datasetId, { allocation });
        }
        const schema = await withEnvironment(params, readSchema);
        return reply.code(201).send(schema);
      },
    );

    routes.get<{ Params: DatasetParams }>(
      `${envPath}/schema`, { schema: { params: datasetParams } },
      ({ params }) => withEnvironment(params, readSchema),
    );

    routes.post<{ Params: DatasetParams; Body: ExecuteMockExamSqlRequest }>(
      `${envPath}/execute`, {
        schema: {
          params: datasetParams,
          body: {
            type: 'object', required: ['sandboxId', 'sql'], additionalProperties: false,
            properties: { sandboxId, sql: { type: 'string', minLength: 1, maxLength: 262144 } },
          },
        },
      },
      ({ params, body }) => withEnvironment(params, (sandbox) =>
        registry.executeSql(sandbox.sandboxId, sandbox.sandboxToken, body.sql), body.sandboxId),
    );

    routes.post<{ Params: DatasetParams; Body: MockExamSandboxRequest }>(
      `${envPath}/reset`, {
        schema: {
          params: datasetParams,
          body: { type: 'object', required: ['sandboxId'], additionalProperties: false, properties: { sandboxId } },
        },
      },
      ({ params, body }) => withEnvironment(params, async (sandbox, env) => {
        // Close can cancel execution immediately, but must let a reserved schema reset finish first.
        if (env.reset) throw new RegistryError(409, 'SANDBOX_BUSY', 'Môi trường thi đang được reset.');
        const reset = registry.resetSandbox(sandbox.sandboxId, sandbox.sandboxToken);
        env.reset = reset;
        try {
          return await reset;
        } finally {
          delete env.reset;
        }
      }, body.sandboxId),
    );

    const gradeBody = {
      type: 'object', required: ['questionId', 'datasetId', 'maxPoints', 'sql'], additionalProperties: false,
      properties: {
        questionId: datasetId, datasetId,
        maxPoints: { type: ['number', 'null'], minimum: 0 },
        sql: { type: 'string', minLength: 1, maxLength: 262144 },
      },
    } as const;
    for (const mockExam of [true, false]) {
      routes.post<{ Params: SessionParams; Body: ExamGradeQuestionRequest }>(
        mockExam ? `${examPath}/grade` : '/api/v1/exam-grading/:sessionId/grade',
        { schema: { params: sessionParams, body: gradeBody } },
        async ({ params, body }) => {
          const id = params.sessionId;
          const exam = sessions.get(id);
          if ((mockExam && !exam) || (exam && !exam.closed && Date.now() < exam.deadlineAt)) {
            throw new RegistryError(409, 'MOCK_EXAM_NOT_CLOSED', 'Phiên thi phải được khóa trước khi chấm.');
          }
          if (grading.has(id)) {
            throw new RegistryError(409, 'EXAM_GRADING_IN_PROGRESS', 'Bài này đang được chấm. Hãy thử lại khi yêu cầu trước đã xong.');
          }
          grading.add(id);
          try {
            if (exam) await close(id, exam);
            return await gradeExamQuestion(body, config, registry);
          } finally {
            grading.delete(id);
          }
        },
      );
    }

    routes.post<{ Params: SessionParams; Body: MockExamDeadlineRequest }>(
      `${examPath}/close`, { schema: { params: sessionParams, body: deadlineBody } },
      async ({ params, body }, reply) => {
        const id = params.sessionId;
        let exam = sessions.get(id);
        if (!exam && body.deadlineAt <= Date.now()) {
          exam = { deadlineAt: body.deadlineAt, environments: new Map(), closed: false };
          sessions.set(id, exam);
        } else {
          exam = register(id, body.deadlineAt);
        }
        await close(id, exam);
        return reply.code(204).send();
      },
    );
  });
}
