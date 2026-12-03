import process from 'node:process';
import { loadDataServiceConfig } from './config.ts';
import { openAndMigrateDatabase } from './db/migrations.ts';
import { buildDataServiceServer } from './http/app.ts';
import { ProcessLock } from './instanceLock.ts';
import { ensureDataDirectories } from './paths.ts';
import { LearningDataRepository } from './repository.ts';

async function main(): Promise<void> {
  const config = loadDataServiceConfig();
  ensureDataDirectories(config.paths);

  const lock = new ProcessLock(config.paths.lockFilePath, config.paths.platform);
  lock.acquire({
    host: config.httpHost,
    port: config.httpPort,
    dataDir: config.paths.dataDir,
  });

  let opened: Awaited<ReturnType<typeof openAndMigrateDatabase>> | null = null;
  let app: ReturnType<typeof buildDataServiceServer> | null = null;
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[DB Studio Data] Received ${signal}, shutting down cleanly...`);
    try {
      if (app) {
        await app.close();
      }
      if (opened?.db.isOpen) {
        opened.db.close();
      }
    } finally {
      lock.release();
    }
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('exit', () => {
    lock.release();
  });

  try {
    opened = await openAndMigrateDatabase({
      dbFilePath: config.paths.dbFilePath,
      backupsDir: config.paths.backupsDir,
      platform: config.paths.platform,
    });

    const repo = new LearningDataRepository({
      db: opened.db,
      paths: config.paths,
      schemaStatus: opened.schemaStatus,
      schemaVersion: opened.schemaVersion,
      supportedSchemaVersion: opened.supportedSchemaVersion,
      schemaMessage: opened.schemaMessage,
    });

    app = buildDataServiceServer(config, repo);
    const bound = await app.listen();
    console.log(
      `[DB Studio Data] Listening on http://${bound.host}:${bound.port} | dataDir=${config.paths.dataDir} | schema=v${opened.schemaVersion} (${opened.schemaStatus})`,
    );
  } catch (err) {
    if (opened?.db.isOpen) {
      opened.db.close();
    }
    lock.release();
    const code = (err as { code?: string })?.code;
    if (code === 'EADDRINUSE') {
      throw new Error(
        `Cổng ${config.httpHost}:${config.httpPort} đang được sử dụng bởi tiến trình khác. DB Studio không tự động đổi cổng hoặc tắt tiến trình khác để bảo toàn dữ liệu.`,
      );
    }
    throw err;
  }
}

main().catch((err) => {
  console.error(
    '[DB Studio Data] Startup failed:',
    err instanceof Error ? err.message : String(err),
  );
  process.exit(1);
});
