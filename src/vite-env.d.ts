/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DATA_SERVICE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
