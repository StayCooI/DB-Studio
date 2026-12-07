/// <reference types="vite/client" />

declare module 'monaco-editor/esm/vs/languages/definitions/_.contribution.js' {
  export function registerLanguage(definition: { id: string; extensions: string[]; aliases: string[]; loader: () => Promise<unknown> }): void;
}

declare module 'monaco-editor/esm/vs/languages/definitions/mysql/mysql.js' {
  export const conf: unknown;
  export const language: unknown;
}
