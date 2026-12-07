import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadServerConfig } from '../src/config.ts';
import { DATASETS_BY_ID } from '../src/datasets/fixtureQlbd.ts';
import { gradeSqlSubmission } from '../src/grading/gradeSql.ts';
import {
  clearGradingQuestionCache,
  loadGradableQuestionsMap,
} from '../src/grading/gradingQuestionBank.ts';
import { MysqlConnectionManager } from '../src/mysql/connectionManager.ts';
import { SandboxRegistry } from '../src/sandbox/sandboxRegistry.ts';
import { findScriptFailureOutcome } from '../src/grading/gradingUtils.ts';

describe('Phase 3.3B — Lab 3.c, 3.d, 4.a, 4.b MySQL Verification & Grading', () => {
  const config = loadServerConfig({
    SQL_QUERY_TIMEOUT_MS: '3000',
    SQL_MAX_ROWS: '200',
    SANDBOX_TTL_MS: '60000',
  });
  let connectionManager: MysqlConnectionManager;
  let sandboxRegistry: SandboxRegistry;

  beforeAll(async () => {
    clearGradingQuestionCache();
    connectionManager = new MysqlConnectionManager(config);
    const health = await connectionManager.checkHealth();
    if (!health.available) {
      throw new Error('Isolated MySQL 8.4 is not running');
    }
    sandboxRegistry = new SandboxRegistry(config, connectionManager);
  });

  afterAll(async () => {
    if (sandboxRegistry) {
      sandboxRegistry.stopExpirySweep();
      await sandboxRegistry.destroyAllSandboxes();
    }
  });

  it('passes all 32 auto-gradable Lab 3.c, 3.d, 4.a, 4.b reference solutions on real MySQL 8.4', async () => {
    const map = loadGradableQuestionsMap();
    const targetIds = Array.from(map.keys()).filter(
      (id) =>
        id.startsWith('lab3-c-') ||
        id.startsWith('lab3-d-') ||
        id.startsWith('lab4-a-') ||
        id.startsWith('lab4-b-'),
    );
    const autoGradableIds = targetIds.filter((id) => (map.get(id)?.testCases.length ?? 0) > 0);
    expect(autoGradableIds.length).toBe(32);

    for (const id of autoGradableIds) {
      const q = map.get(id)!;
      const res = await gradeSqlSubmission({
        questionId: id,
        sql: q.referenceSolution,
        config,
        sandboxRegistry,
      });
      expect(res.passed, `${id} failed: ${res.summaryMessage}`).toBe(true);
      expect(res.status, `${id} status`).toBe('correct');
    }
  }, 60000);

  it('executes all 5 Self-Check reference solutions cleanly on MySQL 8.4 sandbox', async () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'data', 'sql', 'qlbongda-lab3c-4.json'), 'utf8'),
    ) as { id: string; datasetId: string; referenceSolution: string; testCaseIds: string[] }[];

    const selfCheck = raw.filter((q) => q.testCaseIds.length === 0);
    expect(selfCheck.map((q) => q.id)).toEqual([
      'lab4-a-9',
      'lab4-a-10',
      'lab4-b-3',
      'lab4-b-9',
      'lab4-b-10',
    ]);

    for (const q of selfCheck) {
      const ds = DATASETS_BY_ID[q.datasetId];
      expect(ds).toBeDefined();
      const sbx = await sandboxRegistry.createSandbox(q.datasetId, ds);
      try {
        const exec = await sandboxRegistry.executeSql(
          sbx.sandboxId,
          sbx.sandboxToken,
          q.referenceSolution,
          'script',
        );
        const failure = findScriptFailureOutcome(exec.result);
        expect(failure, `${q.id} failed in sandbox: ${JSON.stringify(failure)}`).toBeNull();
      } finally {
        await sandboxRegistry.deleteSandbox(sbx.sandboxId, sbx.sandboxToken);
      }
    }
  }, 30000);

  it('rejects wrong VIEW, Procedure, Trigger, and Constraint submissions', async () => {
    // 1. Wrong VIEW (empty / wrong club)
    const badView = await gradeSqlSubmission({
      questionId: 'lab3-d-1',
      sql: "CREATE VIEW v1 AS SELECT MACT, HOTEN, NGAYSINH, DIACHI, VITRI FROM CAUTHU WHERE MACLB = 'HAGL';",
      config,
      sandboxRegistry,
    });
    expect(badView.passed).toBe(false);
    expect(badView.status).toBe('incorrect');

    // 2. Wrong Procedure (wrong formula)
    const badProc = await gradeSqlSubmission({
      questionId: 'lab4-a-3',
      sql: "DELIMITER //\nCREATE PROCEDURE p3(IN a INT, IN b INT)\nBEGIN\n  SELECT CONCAT('tổng là : ', a - b);\nEND //\nDELIMITER ;",
      config,
      sandboxRegistry,
    });
    expect(badProc.passed).toBe(false);
    expect(badProc.status).toBe('incorrect');

    // 3. Wrong Procedure (wrong OUT parameter count)
    const badProcParams = await gradeSqlSubmission({
      questionId: 'lab4-a-4',
      sql: "DELIMITER //\nCREATE PROCEDURE p4(IN a INT, IN b INT)\nBEGIN\n  SELECT a + b;\nEND //\nDELIMITER ;",
      config,
      sandboxRegistry,
    });
    expect(badProcParams.passed).toBe(false);
    expect(badProcParams.status).toBe('incorrect');

    // 4. Wrong Trigger (no-op trigger that allows invalid position)
    const badTrigger = await gradeSqlSubmission({
      questionId: 'lab4-b-1',
      sql: "DELIMITER //\nCREATE TRIGGER t_noop BEFORE INSERT ON CAUTHU FOR EACH ROW\nBEGIN\n  SET @ok = 1;\nEND //\nDELIMITER ;",
      config,
      sandboxRegistry,
    });
    expect(badTrigger.passed).toBe(false);
    expect(badTrigger.status).toBe('incorrect');

    // 5. Wrong Constraint (cheating by deleting rows instead of adding CHECK)
    const cheatConstraint = await gradeSqlSubmission({
      questionId: 'lab3-c-2',
      sql: 'DELETE FROM HLV_CLB;',
      config,
      sandboxRegistry,
    });
    expect(cheatConstraint.passed).toBe(false);
    expect(cheatConstraint.status).toBe('incorrect');
  }, 30000);
});
