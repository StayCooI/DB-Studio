declare module 'node:sqlite' {
  export type SqlitePrimitive = null | number | bigint | string | Uint8Array;

  export interface StatementSync {
    run(...params: SqlitePrimitive[]): {
      changes: number | bigint;
      lastInsertRowid: number | bigint;
    };
    get<T = Record<string, SqlitePrimitive>>(...params: SqlitePrimitive[]): T | undefined;
    all<T = Record<string, SqlitePrimitive>>(...params: SqlitePrimitive[]): T[];
  }

  export interface DatabaseSyncOptions {
    open?: boolean;
    readOnly?: boolean;
    enableForeignKeyConstraints?: boolean;
    timeout?: number;
  }

  export class DatabaseSync {
    constructor(location: string, options?: DatabaseSyncOptions);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
    readonly isOpen: boolean;
  }

  export function backup(
    sourceDb: DatabaseSync,
    path: string,
    options?: { rate?: number },
  ): Promise<number>;
}

declare module 'node:http' {
  import type { EventEmitter } from 'node:events';

  export interface IncomingMessage extends EventEmitter {
    method?: string;
    url?: string;
    headers: Record<string, string | string[] | undefined>;
    socket: {
      localPort?: number;
      remoteAddress?: string;
    };
    [Symbol.asyncIterator](): AsyncIterableIterator<Uint8Array>;
  }

  export interface ServerResponse {
    statusCode: number;
    setHeader(name: string, value: string | string[]): void;
    writeHead(statusCode: number, headers?: Record<string, string | string[]>): this;
    end(chunk?: string | Uint8Array): void;
  }

  export interface HttpServer extends EventEmitter {
    listen(port: number, host?: string, cb?: () => void): this;
    close(cb?: (err?: Error) => void): this;
    closeAllConnections?: () => void;
    address(): { address: string; port: number; family: string } | string | null;
  }

  export function createServer(
    listener: (req: IncomingMessage, res: ServerResponse) => void,
  ): HttpServer;
}

declare module 'node:events' {
  export class EventEmitter {
    on(event: string, listener: (...args: never[]) => void): this;
    once(event: string, listener: (...args: never[]) => void): this;
    removeListener(event: string, listener: (...args: never[]) => void): this;
  }
}

declare module 'node:crypto' {
  export function randomBytes(size: number): Uint8Array & { toString(encoding?: string): string };
  export function randomUUID(): string;
  export function createHash(algorithm: 'sha256'): {
    update(data: string | Uint8Array): { digest(encoding: 'hex'): string };
  };
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
}

declare module 'node:buffer' {
  export const Buffer: {
    from(input: string | Uint8Array, encoding?: 'utf8' | 'hex' | 'base64'): Uint8Array & {
      toString(encoding?: 'utf8' | 'hex' | 'base64'): string;
      readonly length: number;
    };
    concat(chunks: Uint8Array[]): Uint8Array & {
      toString(encoding?: 'utf8' | 'hex' | 'base64'): string;
      readonly length: number;
    };
    byteLength(str: string, encoding?: 'utf8'): number;
  };
}

declare module 'node:fs' {
  export interface Stats {
    size: number;
    mtimeMs: number;
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  }

  export function existsSync(path: string): boolean;
  export function mkdirSync(path: string, options?: { recursive?: boolean; mode?: number }): void;
  export function chmodSync(path: string, mode: number): void;
  export function statSync(path: string): Stats;
  export function lstatSync(path: string): Stats;
  export function readdirSync(path: string): string[];
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function readFileSync(path: string): Uint8Array;
  export function writeFileSync(
    path: string,
    data: string | Uint8Array,
    options?: { encoding?: 'utf8'; mode?: number; flag?: string },
  ): void;
  export function openSync(path: string, flags: string, mode?: number): number;
  export function writeSync(fd: number, data: string, position?: number | null, encoding?: string): number;
  export function fsyncSync(fd: number): void;
  export function closeSync(fd: number): void;
  export function linkSync(existingPath: string, newPath: string): void;
  export function unlinkSync(path: string): void;
  export function renameSync(oldPath: string, newPath: string): void;
  export function utimesSync(path: string, atime: number | Date, mtime: number | Date): void;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  export function mkdtempSync(prefix: string): string;
  export function cpSync(src: string, dest: string, options?: { recursive?: boolean }): void;
}

declare module 'node:child_process' {
  import type { EventEmitter } from 'node:events';

  export interface ReadableStream extends EventEmitter {
    setEncoding?(encoding: string): this;
  }

  export interface ChildProcess extends EventEmitter {
    readonly pid?: number;
    readonly stdout?: ReadableStream | null;
    readonly stderr?: ReadableStream | null;
    kill(signal?: string | number): boolean;
    readonly exitCode: number | null;
  }

  export function spawn(
    command: string,
    args?: string[],
    options?: {
      cwd?: string;
      env?: Record<string, string | undefined>;
      stdio?: 'pipe' | 'inherit' | 'ignore' | Array<'pipe' | 'inherit' | 'ignore'>;
    },
  ): ChildProcess;

  export function execFileSync(
    command: string,
    args?: string[],
    options?: {
      encoding?: 'utf8';
      timeout?: number;
      stdio?: 'pipe' | 'inherit' | 'ignore' | Array<'pipe' | 'inherit' | 'ignore'>;
    },
  ): string;
}

declare module 'node:net' {
  import type { EventEmitter } from 'node:events';

  export interface Socket extends EventEmitter {
    write(data: string): boolean;
  }

  export function createConnection(
    options: { host: string; port: number },
    connectionListener?: () => void,
  ): Socket;
}

declare module 'node:path' {
  export interface PathModule {
    join(...paths: string[]): string;
    resolve(...paths: string[]): string;
    dirname(p: string): string;
    basename(p: string): string;
    extname(p: string): string;
    relative(from: string, to: string): string;
    isAbsolute(p: string): boolean;
    sep: string;
  }
  export const win32: PathModule;
  export const posix: PathModule;
  export const sep: string;
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
  export function dirname(p: string): string;
  export function basename(p: string): string;
  export function extname(p: string): string;
  export function relative(from: string, to: string): string;
  export function isAbsolute(p: string): boolean;
}

declare module 'node:os' {
  export function homedir(): string;
  export function platform(): string;
  export function tmpdir(): string;
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string;
}

declare module 'node:process' {
  const proc: {
    pid: number;
    execPath: string;
    platform: string;
    arch: string;
    env: Record<string, string | undefined>;
    argv: string[];
    cwd(): string;
    exit(code?: number): never;
    kill(pid: number, signal?: number | string): boolean;
    on(event: string, listener: (...args: never[]) => void): void;
  };
  export default proc;
}
