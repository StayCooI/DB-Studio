import process from 'node:process';
import { loadServerConfig } from './config.ts';
import { buildSqlRunnerApp } from './http/app.ts';
import { MysqlConnectionManager } from './mysql/connectionManager.ts';
import { SandboxRegistry } from './sandbox/sandboxRegistry.ts';

async function main() {
  const config = loadServerConfig();
  const connectionManager = new MysqlConnectionManager(config);
  const sandboxRegistry = new SandboxRegistry(config, connectionManager);

  sandboxRegistry.acquireInstanceLock();

  let app: ReturnType<typeof buildSqlRunnerApp> | null = null;
  let shuttingDown = false;
  const closeApp = async () => { await app?.close(); };

  const shutdown = async (signal: string) => {
    console.log(`[SQL Runner] Received ${signal}, draining and cleaning up sandboxes...`);
    try {
      await closeApp();
      await sandboxRegistry.destroyAllSandboxes();
    } catch (err) {
      console.error('[SQL Runner] Cleanup failed:', err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    } finally {
      sandboxRegistry.releaseInstanceLock();
    }
    process.exit(process.exitCode ?? 0);
  };

  let requestShutdown: (signal: string) => void = () => {};
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'disconnect'] as const) {
    process.on(signal, () => requestShutdown(signal));
  }
  if (process.env.DBSTUDIO_RELEASE === '1' && !process.connected) {
    sandboxRegistry.releaseInstanceLock();
    throw new Error('Thiếu launcher DB Studio.');
  }
  const startup = async () => {
    const health = await connectionManager.checkHealth();
    if (!health.available) throw new Error('Không xác minh được MySQL DB Studio. Kiểm tra cấu hình và log MySQL.');
    if (shuttingDown) return;

    const reconciled = await sandboxRegistry.reconcileAbandonedSandboxes();
    if (reconciled > 0) {
      console.log(`[SQL Runner] Cleaned up ${reconciled} abandoned sandbox(es) from previous run.`);
    }
    if (shuttingDown) return;

    sandboxRegistry.startExpirySweep();
    app = buildSqlRunnerApp({ config, connectionManager, sandboxRegistry });
    await app.listen({ host: config.httpHost, port: config.httpPort });
    if (!shuttingDown && process.connected) process.send?.('ready');
    console.log(`[SQL Runner] Listening on http://${config.httpHost}:${config.httpPort} | MySQL ready (v${health.version})`);
  };

  try {
    const starting = startup();
    requestShutdown = (signal) => {
      if (shuttingDown) return;
      shuttingDown = true;
      void starting.then(() => shutdown(signal)).catch(() => {});
    };
    await starting;
  } catch (err) {
    await closeApp().catch(() => {});
    await sandboxRegistry.destroyAllSandboxes().catch(() => {});
    sandboxRegistry.releaseInstanceLock();
    throw err;
  }
}

main().catch((err) => {
  console.error('[SQL Runner] Failed to start:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
