import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadRuntimeConfig,
  resetRuntimeConfigForTests,
  resolveSqlRunnerBaseUrl,
  SqlLabClient,
} from '@/lib/sqlLabClient';

describe('resolveSqlRunnerBaseUrl', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetRuntimeConfigForTests();
  });

  it('defaults to http://127.0.0.1:3100 when VITE_SQL_RUNNER_URL is unset', () => {
    vi.stubEnv('VITE_SQL_RUNNER_URL', '');
    expect(resolveSqlRunnerBaseUrl()).toBe('http://127.0.0.1:3100');
  });

  it('uses VITE_SQL_RUNNER_URL and trims trailing slashes', () => {
    vi.stubEnv('VITE_SQL_RUNNER_URL', 'http://127.0.0.1:3105///');
    expect(resolveSqlRunnerBaseUrl()).toBe('http://127.0.0.1:3105');
  });

  it('resolves runtime runnerUrl lazily for module-level SqlLabClient instances', async () => {
    vi.stubEnv('VITE_SQL_RUNNER_URL', '');
    const client = new SqlLabClient();
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/__dbstudio_runtime.json') {
        return new Response(
          JSON.stringify({ app: 'db-studio', runnerUrl: 'http://127.0.0.1:3173' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ status: 'ok', service: 'db-studio-sql-runner' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('fetch', fetchMock);

    await loadRuntimeConfig();
    await client.getHealth();

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3173/api/v1/health',
      expect.objectContaining({ method: 'GET' }),
    );
  });
});
