import type http from 'node:http';

export const MAX_PROGRESS_BYTES: number;
export const DEFAULT_MAX_BACKUPS: number;
export const PROGRESS_FILENAME: string;
export const PROFILE_META_FILENAME: string;
export const SUPPORTED_BACKUP_SCHEMA_VERSION: number;

export interface ReadUserProgressResult {
  exists: boolean;
  profileId: string | null;
  revision: number;
  snapshotId: string | null;
  payload: Record<string, unknown> | null;
  raw: string | null;
  sha256: string | null;
  bytes: number;
  updatedAt: string | null;
  path: string;
  recoveredFromBackup?: string;
}

export interface WriteUserProgressResult {
  written: boolean;
  unchanged: boolean;
  profileId: string;
  revision: number;
  snapshotId: string | null;
  sha256: string;
  bytes: number;
  path: string;
  backupsKept: number;
}

export function readUserProgress(
  progressDir: string,
  options?: { supportedBackupSchemaVersion?: number },
): ReadUserProgressResult;

export function writeUserProgressAtomic(
  progressDir: string,
  payloadOrRaw: Record<string, unknown> | string,
  options?: {
    maxBackups?: number;
    maxBytes?: number;
    platform?: NodeJS.Platform;
    expectedRevision?: number | null;
    allowEmptyOverwrite?: boolean;
    writerMeta?: Record<string, unknown>;
    supportedBackupSchemaVersion?: number;
  },
): WriteUserProgressResult;

export function createLocalProgressHandler(options: {
  progressDir: string;
  instanceToken: string;
  maxBytes?: number;
  maxBackups?: number;
  platform?: NodeJS.Platform;
  writerMeta?: Record<string, unknown>;
  supportedBackupSchemaVersion?: number;
}): (
  request: http.IncomingMessage,
  response: http.ServerResponse,
  pathname: string,
) => boolean;
