import raw from './catalog.json'
import type { ProviderCatalogEntry } from '@shared/types'

interface CatalogFile {
  version: number
  generatedFrom: string
  stats: {
    total: number
    curated: number
    modelsDev: number
    verified: number
    requiresConfiguration: number
    byProtocol: Record<string, number>
    byCategory: Record<string, number>
  }
  providers: ProviderCatalogEntry[]
}

const file = raw as unknown as CatalogFile

/** 200+ provider catalog: curated entries + models.dev registry (verified base URLs or marked Requires configuration). */
export const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = file.providers
export const PROVIDER_CATALOG_STATS = file.stats

export const CATALOG_BY_ID: ReadonlyMap<string, ProviderCatalogEntry> = new Map(
  PROVIDER_CATALOG.map((provider) => [provider.id, provider])
)

export const PROTOCOL_LABELS: Record<string, string> = {
  'openai-compatible': 'OpenAI-compatible',
  'anthropic-messages': 'Anthropic Messages',
  'google-gemini': 'Google Gemini',
  'azure-openai': 'Azure OpenAI',
  'aws-bedrock': 'AWS Bedrock',
  'google-vertex': 'Google Vertex',
  custom: 'Custom / Requires configuration'
}