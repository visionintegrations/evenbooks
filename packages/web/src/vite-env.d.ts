/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "false" hides "+ New" items the engine does not support yet (spec 2.3). Default: shown, marked "Soon". */
  readonly VITE_SHOW_PLANNED?: string;
}
