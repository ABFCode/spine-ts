export interface EpubFingerprint {
  schemaVersion: number
  label: string
  archiveHash: string
  entryCount: number
  entries: string[]
  container: {
    parseMode: string
    parseError: string
    rootfiles: Array<{ path: string; mediaType: string }>
    entries: Array<{ path: string; hash: string }>
    encryption: Array<{ algorithm: string; target: string }>
  }
  packages: Array<{
    path: string
    parseMode: string
    parseError: string
    version: string
    prefix: string
    language: string
    dir: string
    uniqueIdentifier: string
    manifest: Array<{
      path: string
      mediaType: string
      properties: string[]
      fallback: string
      mediaOverlay: string
      hash: string
    }>
    spine: Array<{ path: string; linear: string; properties: string[] }>
    metadataProperties: Array<Record<string, string>>
    tocId: string
  }>
  documents: Array<Record<string, unknown> & { path: string }>
  css: Array<Record<string, unknown> & { path: string }>
}

export interface FidelityDiff {
  code: string
  path: string
  expected: unknown
  actual: unknown
}

export const FINGERPRINT_SCHEMA_VERSION: number
export function fingerprintEpub(
  input: Uint8Array | ArrayBuffer,
  options?: { label?: string },
): EpubFingerprint
export function compareEpubFidelity(before: EpubFingerprint, after: EpubFingerprint): FidelityDiff[]
export function summarizeEpubFeatures(fingerprints: EpubFingerprint[]): Record<string, unknown>
export function formatFidelityDiff(diff: FidelityDiff): string
