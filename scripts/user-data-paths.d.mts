export const MYSQL_RELEASE_MIN_PORT: number;
export const MYSQL_RELEASE_MAX_PORT: number;

export function resolveUserDataHome(options?: {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  homeDir?: string;
}): string;

export function resolveProgressDir(
  userDataHome: string,
  options?: { platform?: NodeJS.Platform },
): string;

export function resolvePersonalDocsDir(
  userDataHome: string,
  options?: { platform?: NodeJS.Platform },
): string;

export function resolveProfileLockPath(
  userDataHome: string,
  options?: { platform?: NodeJS.Platform },
): string;

export function resolveRuntimeDir(
  userDataHome: string,
  options?: { platform?: NodeJS.Platform },
): string;

export function resolveManagedNodeDir(
  userDataHome: string,
  options?: { platform?: NodeJS.Platform },
): string;

export function resolveManagedMysqlDir(
  userDataHome: string,
  options?: { platform?: NodeJS.Platform },
): string;

export function resolveSetupTempDir(
  userDataHome: string,
  options?: { platform?: NodeJS.Platform },
): string;

export function resolveSetupLockPath(
  userDataHome: string,
  options?: { platform?: NodeJS.Platform },
): string;

export function resolveSetupSessionsRoot(
  userDataHome: string,
  options?: { platform?: NodeJS.Platform },
): string;

export function resolveSetupSessionDir(
  userDataHome: string,
  sessionId: string,
  options?: { platform?: NodeJS.Platform },
): string;

export function resolveSetupReceiptPath(
  userDataHome: string,
  options?: { platform?: NodeJS.Platform },
): string;

export function readManagedComponentPointer(componentDir: string): Record<string, unknown> | null;

export function resolveManagedMysqlBasedir(
  userDataHome: string,
  options?: { platform?: NodeJS.Platform; exists?: (targetPath: string) => boolean },
): { version: string | null; basedir: string; binaryPath: string } | null;

export function resolveMysqlDir(
  userDataHome: string,
  dbPort: number,
  options?: { platform?: NodeJS.Platform },
): string;

export function readExistingMysqlPortHint(
  userDataHome: string,
  options?: { minPort?: number; maxPort?: number },
): number | null;

export function ensurePrivateDir(
  dirPath: string,
  options?: { platform?: NodeJS.Platform },
): string;

export function resolveMysqlBasedirAndBin(options?: {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  userDataHome?: string;
  exists?: (targetPath: string) => boolean;
  realpath?: (targetPath: string) => string;
}): { basedir: string; mysqldBin: string };
