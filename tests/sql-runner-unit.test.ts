import { describe, expect, it } from 'vitest';
import {
  loadServerConfig,
  parseAllowedOrigins,
  validateBindHost,
  validateDbPort,
  validateProvisionerUser,
} from '../server/src/config.ts';
import { buildSqlRunnerApp } from '../server/src/http/app.ts';
import { ExecutionSemaphore } from '../server/src/limits.ts';
import type { MysqlConnectionManager } from '../server/src/mysql/connectionManager.ts';
import {
  isAllowedSlotDbName,
  isValidSandboxId,
  RegistryError,
  type SandboxRegistry,
} from '../server/src/sandbox/sandboxRegistry.ts';
import {
  isMysqlTimeoutError,
  normalizeMysqlError,
  sanitizeDatabaseText,
} from '../server/src/sql/errorNormalizer.ts';
import { evaluateStatementPolicy } from '../server/src/sql/executionPolicy.ts';
import { preValidateSqlExecution } from '../server/src/sql/sqlExecutor.ts';
import { splitSqlStatements } from '../server/src/sql/sqlSplitter.ts';

describe('Config & Security Guards', () => {
  it('blocks non-loopback HTTP bind hosts and root/system MySQL users', () => {
    expect(validateBindHost('127.0.0.1')).toBe('127.0.0.1');
    expect(() => validateBindHost('0.0.0.0')).toThrow(/forbidden/i);
    expect(() => validateBindHost('192.168.1.10')).toThrow(/forbidden/i);

    expect(validateProvisionerUser('dbstudio_prov')).toBe('dbstudio_prov');
    expect(() => validateProvisionerUser('root')).toThrow(/forbidden/i);
    expect(() => validateProvisionerUser('ROOT')).toThrow(/forbidden/i);
    expect(() => validateProvisionerUser('mysql.sys')).toThrow(/forbidden/i);

    expect(validateDbPort('33070')).toBe(33070);
    expect(() => validateDbPort('3306')).toThrow(/hard-blocked/i);
    expect(() => validateDbPort('33060')).toThrow(/hard-blocked/i);
  });

  it('rejects CORS wildcard and non-local origins', () => {
    const origins = parseAllowedOrigins('http://localhost:5173,http://127.0.0.1:4173');
    expect(origins.has('http://localhost:5173')).toBe(true);
    expect(origins.has('http://127.0.0.1:4173')).toBe(true);

    expect(() => parseAllowedOrigins('*')).toThrow(/forbidden/i);
    expect(() => parseAllowedOrigins('https://evil.example.com')).toThrow(/not allowed/i);
  });
});

describe('Sandbox Identifier Allowlist Validation', () => {
  it('accepts strictly generated sandbox IDs and slot DB names only', () => {
    expect(isValidSandboxId('sbx_0123456789abcdef01234567')).toBe(true);
    expect(isValidSandboxId('sbx_short')).toBe(false);
    expect(isValidSandboxId('mysql')).toBe(false);
    expect(isValidSandboxId('../mysql')).toBe(false);
    expect(isValidSandboxId('sbx_0123456789abcdef01234567; DROP DATABASE x')).toBe(false);

    expect(isAllowedSlotDbName('dbstudio_sbx_01')).toBe(true);
    expect(isAllowedSlotDbName('dbstudio_sbx_24')).toBe(true);
    expect(isAllowedSlotDbName('dbstudio_sbx_00')).toBe(false);
    expect(isAllowedSlotDbName('dbstudio_sbx_25')).toBe(false);
    expect(isAllowedSlotDbName('dbstudio_sbx_custom')).toBe(false);
    expect(isAllowedSlotDbName('mysql')).toBe(false);
  });
});

describe('SQL Splitter & Routine/String Handling', () => {
  it('does not split on semicolons inside strings, backticks, or comments', () => {
    const res = splitSqlStatements(`
      -- Comment with ; semicolon
      # Another ; comment
      /* Block comment ; inside */
      SELECT 'hello; world; ''quoted''' AS s1, "double; \\"quote\\"" AS s2, \`col;1\`
      FROM CAULACBO;
      SELECT 2;
    `);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.statements).toHaveLength(2);
    expect(res.statements[0].sql).toContain("'hello; world; ''quoted'''");
    expect(res.statements[1].sql).toBe('SELECT 2');
  });

  it('handles DELIMITER changes and compound BEGIN...END blocks', () => {
    const res = splitSqlStatements(`
      DELIMITER //
      CREATE PROCEDURE sp_demo(IN x INT)
      BEGIN
        DECLARE v INT DEFAULT 0;
        IF x > 0 THEN
          SET v = x;
        END IF;
        SELECT v AS result;
      END //
      DELIMITER ;
      CALL sp_demo(5);
    `);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.statements).toHaveLength(2);
    expect(res.statements[0].sql).toContain('CREATE PROCEDURE sp_demo');
    expect(res.statements[0].sql).toContain('END IF;');
    expect(res.statements[1].sql).toBe('CALL sp_demo(5)');
  });

  it('handles routine BEGIN...END even with default semicolon delimiter', () => {
    const res = splitSqlStatements(`
      CREATE TRIGGER tr_check BEFORE INSERT ON CAUTHU
      FOR EACH ROW
      BEGIN
        IF NEW.SOAO < 1 THEN
          SET NEW.SOAO = 1;
        END IF;
      END;
      SELECT COUNT(*) FROM CAUTHU;
    `);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.statements).toHaveLength(2);
    expect(res.statements[0].sql).toContain('CREATE TRIGGER tr_check');
    expect(res.statements[1].sql).toBe('SELECT COUNT(*) FROM CAUTHU');
  });

  it('rejects unclosed strings, comments, blocks, and invalid DELIMITER', () => {
    const unclosedStr = splitSqlStatements("SELECT 'unterminated");
    expect(unclosedStr.ok).toBe(false);
    if (!unclosedStr.ok) expect(unclosedStr.code).toBe('UNCLOSED_STRING');

    const unclosedComment = splitSqlStatements('SELECT 1 /* unclosed');
    expect(unclosedComment.ok).toBe(false);
    if (!unclosedComment.ok) expect(unclosedComment.code).toBe('UNCLOSED_COMMENT');

    const invalidDelim = splitSqlStatements('DELIMITER   \nSELECT 1;');
    expect(invalidDelim.ok).toBe(false);
    if (!invalidDelim.ok) expect(invalidDelim.code).toBe('INVALID_DELIMITER');

    const unclosedProc = splitSqlStatements('CREATE PROCEDURE p() BEGIN SELECT 1;');
    expect(unclosedProc.ok).toBe(false);
    if (!unclosedProc.ok) expect(unclosedProc.code).toBe('UNCLOSED_BLOCK');
  });

  it('unwraps MySQL executable comments /*! ... */ into tokens for policy inspection', () => {
    const res = splitSqlStatements('SELECT /*!50000 LOAD_FILE("/etc/passwd") */ AS x;');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.statements[0].containsExecutableComment).toBe(true);
    const decision = evaluateStatementPolicy(res.statements[0]);
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.rule).toBe('FORBIDDEN_FILE_IO');
    }
  });
});

describe('Execution Policy Classification & Enforcement', () => {
  const checkSql = (sql: string) => {
    const split = splitSqlStatements(sql);
    expect(split.ok).toBe(true);
    if (!split.ok) throw new Error(split.message);
    return evaluateStatementPolicy(split.statements[0]);
  };

  it('classifies legitimate read, DML, DDL, view, procedure, trigger, transaction statements', () => {
    expect(checkSql('SELECT c.MACLB, t.HOTEN FROM CAULACBO c JOIN CAUTHU t ON t.MACLB = c.MACLB;')).toEqual({
      allowed: true,
      kind: 'read_query',
    });
    expect(checkSql("INSERT INTO CAULACBO VALUES ('TEST', 'Test FC', NULL, 2025);")).toEqual({
      allowed: true,
      kind: 'dml',
    });
    expect(checkSql('CREATE TABLE DEMO (ID INT PRIMARY KEY);')).toEqual({
      allowed: true,
      kind: 'ddl',
    });
    expect(checkSql('CREATE VIEW V_CLB AS SELECT MACLB FROM CAULACBO;')).toEqual({
      allowed: true,
      kind: 'view',
    });
    expect(checkSql('CREATE PROCEDURE P1() BEGIN SELECT 1; END;')).toEqual({
      allowed: true,
      kind: 'procedure',
    });
    expect(checkSql('CREATE TRIGGER TR1 AFTER INSERT ON CAULACBO FOR EACH ROW BEGIN SET @c = 1; END;')).toEqual({
      allowed: true,
      kind: 'trigger',
    });
    expect(checkSql('START TRANSACTION;')).toEqual({
      allowed: true,
      kind: 'transaction',
    });
  });

  it('blocks privilege escalation, system schemas, qualified DB names, file I/O, and executable smuggling', () => {
    const forbidden = [
      'GRANT ALL ON *.* TO root@localhost;',
      "CREATE USER 'evil'@'localhost' IDENTIFIED BY '123';",
      'SHUTDOWN;',
      'SHOW PROCESSLIST;',
      'SHOW DATABASES;',
      'USE mysql;',
      'DROP DATABASE dbstudio_sbx_01;',
      'CREATE DATABASE evil_db;',
      'SELECT * FROM mysql.user;',
      'SELECT * FROM dbstudio_sbx_02.CAUTHU;',
      'SELECT * FROM otherdb.CAUTHU;',
      'SELECT * FROM CAULACBO, otherdb.CAUTHU;',
      "SELECT * INTO OUTFILE '/tmp/leak.txt' FROM CAUTHU;",
      "SELECT LOAD_FILE('/etc/passwd');",
      'CREATE DEFINER=`root`@`localhost` PROCEDURE p() BEGIN SELECT 1; END;',
      'SET GLOBAL max_connections = 100;',
      '/*!50000 DROP DATABASE dbstudio_sbx_01 */;',
      "PREPARE s FROM 'SELECT 1';",
      'LOCK TABLES CAULACBO WRITE;',
    ];

    for (const sql of forbidden) {
      const decision = checkSql(sql);
      expect(decision.allowed, `Expected policy to reject: ${sql}`).toBe(false);
    }
  });
});

describe('Resource Limits & Error Normalization', { timeout: 20_000 }, () => {
  it('enforces input byte size, script byte size, and statement count limits', () => {
    const config = loadServerConfig({
      SQL_MAX_INPUT_BYTES: '300',
      SQL_MAX_SCRIPT_BYTES: '600',
      SQL_MAX_STATEMENTS: '3',
    });

    const tooBigSingle = preValidateSqlExecution(`SELECT '${'a'.repeat(350)}';`, 'single', config);
    expect(tooBigSingle.ok).toBe(false);
    if (!tooBigSingle.ok) {
      expect(tooBigSingle.outcome.kind).toBe('resource_limit');
      if (tooBigSingle.outcome.kind === 'resource_limit') {
        expect(tooBigSingle.outcome.limitType).toBe('input_size');
      }
    }

    const tooManyStmts = preValidateSqlExecution('SELECT 1; SELECT 2; SELECT 3; SELECT 4;', 'auto', config);
    expect(tooManyStmts.ok).toBe(false);
    if (!tooManyStmts.ok) {
      expect(tooManyStmts.outcome.kind).toBe('resource_limit');
      if (tooManyStmts.outcome.kind === 'resource_limit') {
        expect(tooManyStmts.outcome.limitType).toBe('statement_count');
      }
    }

    const sem = new ExecutionSemaphore(2);
    expect(sem.tryAcquire()).toBe(true);
    expect(sem.tryAcquire()).toBe(true);
    expect(sem.tryAcquire()).toBe(false);
    sem.release();
    expect(sem.tryAcquire()).toBe(true);
  });

  it('normalizes MySQL errors and redacts internal slot/user/path strings', () => {
    const redacted = sanitizeDatabaseText(
      "Table 'dbstudio_sbx_07.MISSING' doesn't exist for 'dbs_stu_07'@'127.0.0.1' at /Users/huy/secret",
      'dbstudio_sbx_07',
    );
    expect(redacted).not.toContain('dbstudio_sbx_07');
    expect(redacted).not.toContain('dbs_stu_07');
    expect(redacted).not.toContain('/Users/huy');

    const normalized = normalizeMysqlError(
      {
        code: 'ER_NO_SUCH_TABLE',
        errno: 1146,
        sqlState: '42S02',
        sqlMessage: "Table 'dbstudio_sbx_01.NOPE' doesn't exist",
      },
      2,
      11,
      'dbstudio_sbx_01',
    );
    expect(normalized.kind).toBe('execution_error');
    expect(normalized.statementIndex).toBe(2);
    expect(normalized.errno).toBe(1146);
    expect(normalized.message).not.toContain('dbstudio_sbx_01');

    expect(isMysqlTimeoutError({ errno: 3024 })).toBe(true);
    expect(isMysqlTimeoutError({ errno: 1317 })).toBe(true);
    expect(isMysqlTimeoutError({ errno: 1064 })).toBe(false);
  });
});

describe('HTTP Request Validation, Origin Guards & Ownership Checks', { timeout: 20_000 }, () => {
  const createTestApp = () => {
    const config = loadServerConfig({
      SQL_RUNNER_PORT: '3100',
      DBSTUDIO_LOCAL_TOKEN: 'unit-test-session-token-123456',
      DB_PROVISIONER_PASSWORD: 'fake-unit-password',
    });

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
    } as unknown as MysqlConnectionManager;

    const fakeRegistry = {
      getActiveCount: () => 0,
      getQuarantinedCount: () => 0,
      createSandbox: async () => ({
        sandboxId: 'sbx_0123456789abcdef01234567',
        sandboxToken: 'valid-sandbox-token',
        datasetId: 'fixture-qlbd-v1',
        datasetName: 'QLBongDa',
        isTestFixture: true,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      }),
      getSchema: async (_id: string, tok: string | undefined) => {
        if (tok !== 'valid-sandbox-token') {
          throw new RegistryError(403, 'FORBIDDEN_SANDBOX_TOKEN', 'Token xác thực sandbox không hợp lệ.');
        }
        return {
          sandboxId: 'sbx_0123456789abcdef01234567',
          datasetId: 'fixture-qlbd-v1',
          datasetName: 'QLBongDa',
          isTestFixture: true,
          expiresAt: new Date().toISOString(),
          tables: [],
          views: [],
          routines: [],
          triggers: [],
        };
      },
      executeSql: async () => {
        throw new RegistryError(403, 'FORBIDDEN_SANDBOX_TOKEN', 'Token xác thực sandbox không hợp lệ.');
      },
      resetSandbox: async () => {
        throw new RegistryError(403, 'FORBIDDEN_SANDBOX_TOKEN', 'Token xác thực sandbox không hợp lệ.');
      },
      deleteSandbox: async () => {
        throw new RegistryError(403, 'FORBIDDEN_SANDBOX_TOKEN', 'Token xác thực sandbox không hợp lệ.');
      },
    } as unknown as SandboxRegistry;

    return {
      app: buildSqlRunnerApp({ config, connectionManager: fakeConnMgr, sandboxRegistry: fakeRegistry }),
      sessionToken: config.sessionToken,
    };
  };

  it('rejects untrusted Origin, cross-site Sec-Fetch-Site, and invalid Host headers', async () => {
    const { app, sessionToken } = createTestApp();

    const evilOrigin = await app.inject({
      method: 'POST',
      url: '/api/v1/sandboxes',
      headers: {
        host: '127.0.0.1:3100',
        origin: 'https://evil.example',
        'x-dbstudio-session': sessionToken,
      },
      payload: { datasetId: 'fixture-qlbd-v1' },
    });
    expect(evilOrigin.statusCode).toBe(403);
    expect(evilOrigin.headers['access-control-allow-origin']).toBeUndefined();

    const crossSite = await app.inject({
      method: 'POST',
      url: '/api/v1/session',
      headers: {
        host: '127.0.0.1:3100',
        'sec-fetch-site': 'cross-site',
        'x-dbstudio-client': 'db-studio-web',
      },
      payload: {},
    });
    expect(crossSite.statusCode).toBe(403);

    const dnsRebindHost = await app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: {
        host: 'attacker.example:3100',
      },
    });
    expect(dnsRebindHost.statusCode).toBe(403);

    await app.close();
  });

  it('enforces schema validation, session token, and sandbox ownership token', async () => {
    const { app, sessionToken } = createTestApp();

    const noSession = await app.inject({
      method: 'POST',
      url: '/api/v1/sandboxes',
      headers: { host: '127.0.0.1:3100' },
      payload: { datasetId: 'fixture-qlbd-v1' },
    });
    expect(noSession.statusCode).toBe(401);

    const badDatasetPayload = await app.inject({
      method: 'POST',
      url: '/api/v1/sandboxes',
      headers: {
        host: '127.0.0.1:3100',
        'x-dbstudio-session': sessionToken,
      },
      payload: { datasetId: 'fixture-qlbd-v1', extraField: 'blocked' },
    });
    expect(badDatasetPayload.statusCode).toBe(400);

    const badSandboxId = await app.inject({
      method: 'POST',
      url: '/api/v1/sandboxes/mysql/execute',
      headers: {
        host: '127.0.0.1:3100',
        'x-dbstudio-session': sessionToken,
      },
      payload: { sql: 'SELECT 1' },
    });
    expect(badSandboxId.statusCode).toBe(400);

    const wrongSandboxToken = await app.inject({
      method: 'GET',
      url: '/api/v1/sandboxes/sbx_0123456789abcdef01234567/schema',
      headers: {
        host: '127.0.0.1:3100',
        'x-dbstudio-session': sessionToken,
        'x-sandbox-token': 'stolen-or-wrong-token',
      },
    });
    expect(wrongSandboxToken.statusCode).toBe(403);

    const capsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/capabilities',
      headers: {
        host: '127.0.0.1:3100',
        'x-dbstudio-session': sessionToken,
      },
    });
    expect(capsRes.statusCode).toBe(200);
    const capsData = JSON.parse(capsRes.body);
    expect(capsData.limits.maxScriptDurationMs).toBe(15000);

    await app.close();
  });

  it('allows db-studio-setup and rejects unknown X-DBStudio-Client headers for session initialization', async () => {
    const { app } = createTestApp();

    const setupSessionRes = await app.inject({
      method: 'POST',
      url: '/api/v1/session',
      headers: {
        host: '127.0.0.1:3100',
        'x-dbstudio-client': 'db-studio-setup',
      },
      payload: {},
    });
    expect(setupSessionRes.statusCode).toBe(200);
    const setupSessionBody = JSON.parse(setupSessionRes.body);
    expect(typeof setupSessionBody.sessionToken).toBe('string');
    expect(setupSessionBody.sessionToken.length).toBeGreaterThan(0);

    const unknownClientRes = await app.inject({
      method: 'POST',
      url: '/api/v1/session',
      headers: {
        host: '127.0.0.1:3100',
        'x-dbstudio-client': 'unknown-client',
      },
      payload: {},
    });
    expect(unknownClientRes.statusCode).toBe(403);
    const unknownBody = JSON.parse(unknownClientRes.body);
    expect(unknownBody.error.code).toBe('CLIENT_HEADER_REQUIRED');

    await app.close();
  });
});
