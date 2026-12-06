import crypto from 'node:crypto';
import { validateProvisionerUser } from '../server/src/config.ts';

const SLOT_COUNT = 24;
const SANDBOX_PRIVILEGES = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'CREATE',
  'ALTER',
  'DROP',
  'INDEX',
  'REFERENCES',
  'CREATE VIEW',
  'SHOW VIEW',
  'CREATE ROUTINE',
  'ALTER ROUTINE',
  'EXECUTE',
  'TRIGGER',
].join(', ');

export const WINDOWS_SHUTDOWN_USER = 'dbstudio_shutdown';

export function randomSecret(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function makeBootstrap(provisionerUser) {
  validateProvisionerUser(provisionerUser);
  const provisionerPassword = randomSecret();
  const provisioner = `'${provisionerUser}'@'127.0.0.1'`;
  const statements = [
    `CREATE USER IF NOT EXISTS ${provisioner} IDENTIFIED BY '${provisionerPassword}'`,
    `ALTER USER ${provisioner} IDENTIFIED BY '${provisionerPassword}'`,
  ];
  const slots = Array.from({ length: SLOT_COUNT }, (_, index) => {
    const slotIndex = index + 1;
    const suffix = String(slotIndex).padStart(2, '0');
    const dbName = `dbstudio_sbx_${suffix}`;
    const user = `dbs_stu_${suffix}`;
    const password = randomSecret();
    const account = `'${user}'@'127.0.0.1'`;
    const schema = "`" + dbName + "`";
    statements.push(
      `CREATE DATABASE IF NOT EXISTS ${schema} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
      `GRANT ${SANDBOX_PRIVILEGES} ON ${schema}.* TO ${provisioner}`,
      `CREATE USER IF NOT EXISTS ${account} IDENTIFIED BY '${password}'`,
      `ALTER USER ${account} IDENTIFIED BY '${password}' WITH MAX_USER_CONNECTIONS 8`,
      `GRANT ${SANDBOX_PRIVILEGES} ON ${schema}.* TO ${account}`,
    );
    return { slotIndex, dbName, user, password };
  });
  return {
    provisionerUser, provisionerPassword, slots, statements,
    instanceId: `dbstudio-inst-${crypto.randomBytes(12).toString('hex')}`,
  };
}

export function windowsBootstrapSql(plan, shutdownSecret) {
  if (!/^[A-Za-z0-9_-]+$/.test(shutdownSecret)) throw new Error('Mật khẩu shutdown không hợp lệ.');
  const account = `'${WINDOWS_SHUTDOWN_USER}'@'127.0.0.1'`;
  return [
    "ALTER USER 'root'@'localhost' ACCOUNT LOCK",
    ...plan.statements,
    `CREATE USER ${account} IDENTIFIED BY '${shutdownSecret}' REQUIRE SSL`,
    `GRANT SHUTDOWN ON *.* TO ${account}`,
  ].map((statement) => statement + ';\n').join('');
}

export function windowsMysqlFlags(initFile) {
  return [
    '--no-monitor', '--named-pipe=OFF', '--shared-memory=OFF', '--require-secure-transport=ON',
    ...(initFile ? [`--init-file=${initFile}`] : []),
  ];
}
