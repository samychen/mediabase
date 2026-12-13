export interface BundleManifest {
  name: string;
  version: string;
  tier: 'standard' | 'full';
  arch: string;
}

export function resolveUserDataDir(options?: {
  appDataDir?: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
}): string;

export function ensureWritableMediaMtxConfig(options: {
  templatePath?: string;
  userDataDir: string;
}): string;

export function readBundleManifest(resourcesDir: string): BundleManifest;

export function composeLdLibraryPath(
  extraDirs: string[],
  existingValue?: string,
): string;

export function buildHostEnv(options: {
  resourcesDir: string;
  userDataDir: string;
  port: number;
  host?: string;
  tier?: 'standard' | 'full';
  mtxConfigPath?: string;
  baseEnv?: Record<string, string | undefined>;
  fsExists?: (filePath: string) => boolean;
}): Record<string, string | undefined>;
