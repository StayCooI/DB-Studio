export const SUPPORTED_STORAGE_SCHEMA_VERSION: number;
export const SUPPORTED_BACKUP_SCHEMA_VERSION: number;

export function checkProfileCompatibility(
  userDataHome: string,
  options?: {
    supportedStorageSchemaVersion?: number;
    supportedBackupSchemaVersion?: number;
  },
): Record<string, unknown> | null;

export class ProfileLock {
  constructor(options: {
    userDataHome: string;
    lockPath?: string;
    ownerMeta?: Record<string, unknown>;
    platform?: NodeJS.Platform;
    isProcessAlive?: (pid: number, existingMeta?: Record<string, unknown>) => boolean;
  });
  acquire(): Record<string, unknown>;
  release(): void;
}
