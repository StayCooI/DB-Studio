import type { SqlResourceLimitsDto } from '../../shared/sqlLabContract.ts';

export type ResourceLimits = SqlResourceLimitsDto;

export const DEFAULT_RESOURCE_LIMITS: ResourceLimits = {
  maxInputBytes: 32 * 1024,
  maxScriptBytes: 64 * 1024,
  maxStatements: 40,
  queryTimeoutMs: 3000,
  maxScriptDurationMs: 15000,
  lockWaitTimeoutSec: 3,
  maxRows: 200,
  maxResponseBytes: 512 * 1024,
  maxConcurrentSandboxes: 10,
  maxConcurrentExecutions: 4,
  sandboxTtlMs: 30 * 60 * 1000,
};

export function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid ${name}=${raw}. Expected integer between ${min} and ${max}.`);
  }
  return parsed;
}

export class ExecutionSemaphore {
  private active = 0;
  private readonly maxConcurrent: number;

  constructor(maxConcurrent: number) {
    this.maxConcurrent = maxConcurrent;
  }

  tryAcquire(): boolean {
    if (this.active >= this.maxConcurrent) {
      return false;
    }
    this.active += 1;
    return true;
  }

  release(): void {
    if (this.active > 0) {
      this.active -= 1;
    }
  }

  getActiveCount(): number {
    return this.active;
  }
}

export function measureJsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}
