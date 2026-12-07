import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getRuntimeDiscoveryState,
  loadRuntimeConfig,
  resetRuntimeConfigForTests,
  resolveSqlRunnerBaseUrl,
  setProductionOverrideForTests,
  SqlLabApiError,
  SqlLabClient,
  tryResolveSqlRunnerBaseUrl,
} from '@/lib/sqlLabClient';
import { evaluateSqlMockPreflight } from '@/features/sql-mock-exam/SqlMockExamScreen';
import { buildSqlRunnerApp } from '../server/src/http/app';
import { DEFAULT_RESOURCE_LIMITS } from '../server/src/limits';
import type { ServerConfig } from '../server/src/config';
import type { MysqlConnectionManager } from '../server/src/mysql/connectionManager';
import type { SandboxRegistry } from '../server/src/sandbox/sandboxRegistry';

describe('WP1 — SQL Runner runtime discovery & identity reliability', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetRuntimeConfigForTests();
  });

  it('never falls back silently to dev port 3100 in production builds when manifest is missing', async () => {
    vi.stubEnv('VITE_SQL_RUNNER_URL', '');
    setProductionOverrideForTests(true);
    const calledUrls: string[] = [];

    const fetchMock = vi.fn(async (url: string) => {
      calledUrls.push(String(url));
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('fetch', fetchMock);

    const state = await loadRuntimeConfig({ force: true, isProd: true, fetchImpl: fetchMock as unknown as typeof fetch });
    expect(state.status).toBe('manifest_unavailable');
    expect(state.runnerBaseUrl).toBeNull();
    expect(tryResolveSqlRunnerBaseUrl({ isProd: true })).toBeNull();
    expect(resolveSqlRunnerBaseUrl({ isProd: true })).toBe('');

    const client = new SqlLabClient(undefined, { isProd: true });
    await expect(client.getHealth()).rejects.toMatchObject({
      code: 'RUNTIME_CONFIG_UNAVAILABLE',
    });
    expect(calledUrls.some((u) => u.includes(':3100'))).toBe(false);
  });

  it('rejects malformed or non-loopback runtime manifests in production without falling back to :3100', async () => {
    vi.stubEnv('VITE_SQL_RUNNER_URL', '');
    setProductionOverrideForTests(true);
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          app: 'db-studio',
          runnerUrl: 'https://evil.example.com:3199',
          instanceToken: 'tok-123',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('fetch', fetchMock);

    const state = await loadRuntimeConfig({ force: true, isProd: true, fetchImpl: fetchMock as unknown as typeof fetch });
    expect(state.status).toBe('manifest_invalid');
    expect(state.runnerBaseUrl).toBeNull();

    const client = new SqlLabClient(undefined, { isProd: true });
    await expect(client.getHealth()).rejects.toMatchObject({
      code: 'RUNTIME_CONFIG_INVALID',
    });
  });

  it('rejects production manifests missing instanceToken', async () => {
    vi.stubEnv('VITE_SQL_RUNNER_URL', '');
    setProductionOverrideForTests(true);
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          app: 'db-studio',
          runnerUrl: 'http://127.0.0.1:3198',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('fetch', fetchMock);

    const state = await loadRuntimeConfig({ force: true, isProd: true, fetchImpl: fetchMock as unknown as typeof fetch });
    expect(state.status).toBe('manifest_invalid');
    expect(tryResolveSqlRunnerBaseUrl({ isProd: true })).toBeNull();
  });

  it('rejects Runner identity mismatches when instanceToken or buildSha disagrees', async () => {
    vi.stubEnv('VITE_SQL_RUNNER_URL', '');
    setProductionOverrideForTests(true);
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url) === '/__dbstudio_runtime.json') {
        return new Response(
          JSON.stringify({
            app: 'db-studio',
            runnerUrl: 'http://127.0.0.1:3198',
            instanceToken: 'expected-token-abc',
            buildSha: 'sha-new',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          status: 'ok',
          service: 'db-studio-sql-runner',
          apiVersion: 'v1',
          mysqlAvailable: true,
          mysqlVersion: '8.4.11',
          activeSandboxes: 0,
          instanceToken: 'stale-foreign-token',
          buildSha: 'sha-old',
          timestamp: new Date().toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('fetch', fetchMock);

    await loadRuntimeConfig({ force: true, isProd: true, fetchImpl: fetchMock as unknown as typeof fetch });
    const client = new SqlLabClient(undefined, { isProd: true });
    await expect(client.getHealth()).rejects.toMatchObject({
      code: 'RUNNER_IDENTITY_MISMATCH',
    });
    expect(getRuntimeDiscoveryState().status).toBe('token_mismatch');
  });

  it('recovers via reconnect() when SQL Runner moves to a newly discovered runtime port', async () => {
    vi.stubEnv('VITE_SQL_RUNNER_URL', '');
    setProductionOverrideForTests(true);
    let currentRunnerUrl = 'http://127.0.0.1:3173';
    let currentToken = 'tok-1';

    const fetchMock = vi.fn(async (url: string) => {
      const sUrl = String(url);
      if (sUrl === '/__dbstudio_runtime.json') {
        return new Response(
          JSON.stringify({
            app: 'db-studio',
            runnerUrl: currentRunnerUrl,
            instanceToken: currentToken,
            buildSha: 'sha-1',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (sUrl.startsWith('http://127.0.0.1:3173/')) {
        throw new TypeError('ECONNREFUSED');
      }
      if (sUrl === 'http://127.0.0.1:3192/api/v1/health') {
        return new Response(
          JSON.stringify({
            status: 'ok',
            service: 'db-studio-sql-runner',
            apiVersion: 'v1',
            mysqlAvailable: true,
            mysqlVersion: '8.4.11',
            activeSandboxes: 0,
            sandboxReady: true,
            freeSlots: 4,
            instanceToken: 'tok-2',
            buildSha: 'sha-1',
            timestamp: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('unexpected', { status: 500 });
    });
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('fetch', fetchMock);

    await loadRuntimeConfig({ force: true, isProd: true, fetchImpl: fetchMock as unknown as typeof fetch });
    const client = new SqlLabClient(undefined, { isProd: true });

    // Switch runtime manifest to new runner port & reconnect
    currentRunnerUrl = 'http://127.0.0.1:3192';
    currentToken = 'tok-2';
    const health = await client.reconnect();
    expect(health.mysqlAvailable).toBe(true);
    expect(health.instanceToken).toBe('tok-2');
    expect(tryResolveSqlRunnerBaseUrl({ isProd: true })).toBe('http://127.0.0.1:3192');
  });

  it('retries transient failure on /__dbstudio_runtime.json and discovers non-default runner port', async () => {
    vi.stubEnv('VITE_SQL_RUNNER_URL', '');
    setProductionOverrideForTests(true);
    let attempts = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url) === '/__dbstudio_runtime.json') {
        attempts += 1;
        if (attempts === 1) throw new Error('Transient startup delay');
        return new Response(
          JSON.stringify({
            app: 'db-studio',
            runnerUrl: 'http://127.0.0.1:3199',
            instanceToken: 'tok-retry',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('ok', { status: 200 });
    });
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('fetch', fetchMock);

    const state = await loadRuntimeConfig({ force: true, isProd: true, fetchImpl: fetchMock as unknown as typeof fetch });
    expect(attempts).toBe(2);
    expect(state.status).toBe('ready');
    expect(state.runnerBaseUrl).toBe('http://127.0.0.1:3199');
  });

  it('preflight distinguishes ready, mysql_unavailable, sandbox_unavailable, and runtime identity errors', async () => {
    const fakeClient = {
      getHealth: vi.fn(),
      reconnect: vi.fn(),
    } as unknown as SqlLabClient;

    (fakeClient.getHealth as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 'degraded',
      service: 'db-studio-sql-runner',
      apiVersion: 'v1',
      mysqlAvailable: false,
      mysqlVersion: null,
      activeSandboxes: 0,
      sandboxReady: false,
      timestamp: '',
    });
    expect((await evaluateSqlMockPreflight(fakeClient)).status).toBe('mysql_unavailable');

    (fakeClient.getHealth as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 'ok',
      service: 'db-studio-sql-runner',
      apiVersion: 'v1',
      mysqlAvailable: true,
      mysqlVersion: '8.4.11',
      activeSandboxes: 4,
      sandboxReady: false,
      freeSlots: 0,
      timestamp: '',
    });
    expect((await evaluateSqlMockPreflight(fakeClient)).status).toBe('sandbox_unavailable');

    (fakeClient.getHealth as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new SqlLabApiError(503, 'RUNNER_IDENTITY_MISMATCH', 'Sai token'),
    );
    expect((await evaluateSqlMockPreflight(fakeClient)).status).toBe('runtime_error');

    (fakeClient.reconnect as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 'ok',
      service: 'db-studio-sql-runner',
      apiVersion: 'v1',
      mysqlAvailable: true,
      mysqlVersion: '8.4.11',
      activeSandboxes: 0,
      sandboxReady: true,
      freeSlots: 4,
      timestamp: '',
    });
    const readyRes = await evaluateSqlMockPreflight(fakeClient, true);
    expect(readyRes.status).toBe('ready');
    expect(readyRes.freeSlots).toBe(4);
  });

  it('server /api/v1/health exposes instanceToken, dbPort, buildSha, and sandboxReady', async () => {
    const prevToken = process.env.DBSTUDIO_INSTANCE_TOKEN;
    const prevSha = process.env.DBSTUDIO_BUILD_SHA;
    process.env.DBSTUDIO_INSTANCE_TOKEN = 'test-instance-tok';
    process.env.DBSTUDIO_BUILD_SHA = 'deadbeef';
    const app = buildSqlRunnerApp({
      config: {
        httpHost: '127.0.0.1',
        httpPort: 3100,
        allowedOrigins: new Set(['http://127.0.0.1:4273']),
        sessionToken: 'sess-tok',
        dbHost: '127.0.0.1',
        dbPort: 33088,
        dbLocalDir: '/tmp/nonexistent',
        dbSslCaPath: '/tmp/nonexistent/ca.pem',
        provisionerUser: 'dbstudio_prov',
        provisionerPassword: 'pw',
        slotsFilePath: '/tmp/nonexistent/slots.json',
        instanceFilePath: '/tmp/nonexistent/instance.json',
        activeManifestPath: '/tmp/nonexistent/active.json',
        instanceLockPath: '/tmp/nonexistent/lock.json',
        limits: DEFAULT_RESOURCE_LIMITS,
      } satisfies ServerConfig,
      connectionManager: {
        checkHealth: async () => ({ available: true, version: '8.4.11' }),
      } as unknown as MysqlConnectionManager,
      sandboxRegistry: {
        getActiveCount: () => 0,
        getQuarantinedCount: () => 0,
        getReadinessInfo: () => ({ initialized: true, freeSlots: 3, maxConcurrentSandboxes: 4 }),
      } as unknown as SandboxRegistry,
    });

    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { host: '127.0.0.1:3100' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.instanceToken).toBe('test-instance-tok');
      expect(body.buildSha).toBe('deadbeef');
      expect(body.dbPort).toBe(33088);
      expect(body.sandboxReady).toBe(true);
      expect(body.freeSlots).toBe(3);
    } finally {
      await app.close();
      if (prevToken === undefined) delete process.env.DBSTUDIO_INSTANCE_TOKEN;
      else process.env.DBSTUDIO_INSTANCE_TOKEN = prevToken;
      if (prevSha === undefined) delete process.env.DBSTUDIO_BUILD_SHA;
      else process.env.DBSTUDIO_BUILD_SHA = prevSha;
    }
  });

  it('prefers /__dbstudio_runtime.json over baked build-time .env VITE_SQL_RUNNER_URL in production mode', async () => {
    vi.stubEnv('VITE_SQL_RUNNER_URL', 'http://127.0.0.1:3100');
    setProductionOverrideForTests(true);
    const calledUrls: string[] = [];

    const fetchMock = vi.fn(async (url: string) => {
      calledUrls.push(String(url));
      if (url === '/__dbstudio_runtime.json') {
        return new Response(
          JSON.stringify({
            app: 'db-studio',
            runnerUrl: 'http://127.0.0.1:3198',
            instanceToken: 'tok-3198',
            buildSha: 'sha-3198',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          status: 'ok',
          service: 'db-studio-sql-runner',
          mysqlAvailable: true,
          sandboxReady: true,
          instanceToken: 'tok-3198',
          buildSha: 'sha-3198',
          dbPort: 33086,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('fetch', fetchMock);

    const client = new SqlLabClient(undefined, { isProd: true });
    await client.getHealth();
    expect(calledUrls).toContain('http://127.0.0.1:3198/api/v1/health');
    expect(calledUrls.some((u) => u.includes(':3100'))).toBe(false);

    resetRuntimeConfigForTests();
    vi.stubEnv('VITE_SQL_RUNNER_URL', 'http://127.0.0.1:3100');
    setProductionOverrideForTests(true);
    const failUrls: string[] = [];
    const failFetch = vi.fn(async (url: string) => {
      failUrls.push(String(url));
      return new Response('missing', { status: 404 });
    });
    vi.stubGlobal('fetch', failFetch);

    await expect(new SqlLabClient(undefined, { isProd: true }).getHealth()).rejects.toMatchObject({
      code: 'RUNTIME_CONFIG_UNAVAILABLE',
    });
    expect(failUrls.some((u) => u.includes(':3100'))).toBe(false);
  });
});
