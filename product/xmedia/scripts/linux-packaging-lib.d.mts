export interface PackArgs {
  target: 'portable' | 'electron' | 'all';
  tier: 'standard' | 'full';
  arch: 'x64' | 'arm64';
  version: string;
  engineDir: string;
  mtxBin: string;
  cefDir: string;
  nodeBin: string;
  outDir: string;
  allowMissingNative: boolean;
  skipElectronBuilder: boolean;
  help: boolean;
}

export interface TierManifest {
  tier: 'standard' | 'full';
  includesCef: boolean;
  requiredBinaries: string[];
  cefRequiredFiles: string[];
  description: string;
}

export interface BundleMetadata {
  name: string;
  version: string;
  platform: 'linux';
  arch: string;
  tier: 'standard' | 'full';
  includesCef: boolean;
  target: string;
  missingNative: string[];
  builtAt: string;
}

export const VALID_TARGETS: Set<string>;
export const VALID_TIERS: Set<string>;
export const VALID_ARCHES: Set<string>;

export function parsePackArgs(argv?: string[]): PackArgs;
export function resolveTierManifest(tier?: string): TierManifest;
export function isSystemSharedLib(sonameOrPath: string): boolean;
export function renderLauncherScript(options?: {
  tier?: string;
  version?: string;
  defaultPort?: number;
}): string;
export function renderDesktopEntry(options?: {
  execPath?: string;
  iconPath?: string;
  name?: string;
  comment?: string;
}): string;
export function renderInstallDesktopScript(): string;
export function computeBundleMetadata(options?: {
  version?: string;
  tier?: string;
  arch?: string;
  target?: string;
  missingNative?: string[];
  builtAt?: string;
}): BundleMetadata;
