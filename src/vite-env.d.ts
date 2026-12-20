/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_AWS_SYNC_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
