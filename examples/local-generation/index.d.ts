export declare const DEFAULT_LOCAL_BASE_URL: string;
export declare const DEFAULT_LOCAL_MODEL: string;
export declare function resolveLocalGeneration(env: Readonly<Record<string, string | undefined>>): {
  readonly endpoint: string;
  readonly model: string;
};
