import type { IncomingMessage, ServerResponse } from 'node:http';

export function createBundledDocsHandler(
  bundledDocsRoot: string,
): (request: IncomingMessage, response: ServerResponse) => boolean;
