import type http from 'node:http';

export const MAX_PERSONAL_DOC_BYTES: number;

export function resolvePersonalDocBlobPath(
  personalDocsDir: string,
  sha256: string,
): { blobsDir: string; blobPath: string };

export function writePersonalDocBlobAtomic(
  personalDocsDir: string,
  expectedSha256: string,
  buffer: Buffer,
  options?: { maxBytes?: number; platform?: NodeJS.Platform },
): {
  written: boolean;
  deduplicated: boolean;
  sha256: string;
  bytes: number;
  path: string;
};

export function readPersonalDocBlobStat(
  personalDocsDir: string,
  sha256: string,
): { exists: boolean; size: number; path: string };

export function deletePersonalDocBlob(
  personalDocsDir: string,
  sha256: string,
): { deleted: boolean };

export function sanitizeInlineFileName(nameHint?: string): string;

export function detectInlineContentType(filePath: string, nameHint?: string): string;

export function createLocalPersonalDocsHandler(options: {
  personalDocsDir: string;
  instanceToken: string;
  maxBytes?: number;
  platform?: NodeJS.Platform;
}): (
  request: http.IncomingMessage,
  response: http.ServerResponse,
  pathname: string,
) => boolean;
