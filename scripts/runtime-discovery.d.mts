export interface DiscoveryOptions {
  env?: Record<string, string | undefined>
  home?: string
  platform?: NodeJS.Platform
  system?: boolean
}

export function findOnPath(command: string, envPath?: string): string | null
export function findChromium(opts?: DiscoveryOptions): string | null
export function findRuntime(name: 'bun' | 'deno', opts?: DiscoveryOptions): string | null
