import type { PrivateModelSyncResult, Settings } from '@shared/types'
import type { ModelInfo, PuterStatus } from '@shared/models'
import { DEFAULT_MODEL_ID, PUBLIC_MODELS } from '@shared/models'
import { clampReasoningLevel, defaultReasoningLevel, reasoningLevelsForModel } from '@shared/reasoning/policy'
import {
  applyPuterCatalogSync,
  currentPrivateModels,
  privateBuildEnabled
} from '@private-workspace'
import { listPuterCatalog, puterStatus } from './puter'

export function isPrivateUnlocked(status: PuterStatus): boolean {
  return privateBuildEnabled && status.signedIn && status.allowed
}

function privateCatalogIds(): Set<string> {
  return new Set(currentPrivateModels().map((model) => model.id))
}

/** Models the renderer may select right now (private models only when unlocked). */
export async function listModels(): Promise<ModelInfo[]> {
  if (!privateBuildEnabled) return [...PUBLIC_MODELS]
  const status = await puterStatus()
  if (isPrivateUnlocked(status)) return [...PUBLIC_MODELS, ...currentPrivateModels()]
  return [...PUBLIC_MODELS]
}

export function findPublicModel(modelId: string): ModelInfo | undefined {
  return PUBLIC_MODELS.find((model) => model.id === modelId)
}

function customModel(modelId: string, settings: Settings): ModelInfo {
  const levels = reasoningLevelsForModel(modelId)
  return {
    id: modelId,
    displayName: modelId,
    providerId: 'custom',
    route: settings.route,
    supportsTools: true,
    supportsReasoning: levels.length > 0,
    reasoningLevels: levels,
    defaultReasoningLevel: defaultReasoningLevel(modelId),
    visibility: 'public',
    source: 'custom'
  }
}

/**
 * Resolve the model (and therefore provider route) for a request.
 * Private models require BOTH the private build flag and a runtime-unlocked
 * Puter identity; anything else falls through to the public OpenAI-compatible
 * endpoint configured in Settings.
 */
export async function resolveModelForRequest(
  settings: Settings,
  requestedModelId?: string
): Promise<ModelInfo> {
  const modelId = (requestedModelId || settings.modelId || DEFAULT_MODEL_ID).trim()
  const builtin = findPublicModel(modelId)
  if (builtin) return builtin

  if (privateBuildEnabled) {
    const status = await puterStatus()
    if (isPrivateUnlocked(status)) {
      const curated = currentPrivateModels().find((model) => model.id === modelId)
      if (curated) return curated
      if (/^[\w.-]+\/[\w.:-]+$/.test(modelId)) {
        const levels = reasoningLevelsForModel(modelId)
        return {
          id: modelId,
          displayName: modelId,
          providerId: 'puter',
          route: 'puter_ai',
          supportsTools: true,
          supportsReasoning: levels.length > 0,
          reasoningLevels: levels,
          defaultReasoningLevel: defaultReasoningLevel(modelId),
          visibility: 'private',
          source: 'catalog'
        }
      }
    } else if (privateCatalogIds().has(modelId)) {
      throw new Error(
        'That model is part of the Private Developer Workspace. Sign in with an allowlisted Puter account in Settings to unlock it.'
      )
    }
  }
  return customModel(modelId, settings)
}

/** Re-list the effective catalog (private models only when the workspace is unlocked). */
export async function refreshModels(): Promise<ModelInfo[]> {
  return listModels()
}

/**
 * "Sync Puter Model IDs": fetch Puter's live model list, match the 20 curated
 * entries by display name, cache resolved IDs locally and flag anything that
 * Puter no longer exposes as `ID unverified` instead of keeping a dead slug.
 */
export async function syncPuterModels(): Promise<PrivateModelSyncResult> {
  if (!privateBuildEnabled) {
    return {
      ok: false,
      matched: 0,
      total: 0,
      unmatched: [],
      error: 'Private Developer Workspace is not included in this build.'
    }
  }
  const status = await puterStatus()
  if (!isPrivateUnlocked(status)) {
    return {
      ok: false,
      matched: 0,
      total: 0,
      unmatched: [],
      error: 'Connect an allowlisted Puter account in Settings → Private Workspace before syncing model IDs.'
    }
  }
  let remote: unknown[]
  try {
    remote = await listPuterCatalog()
  } catch (error) {
    return {
      ok: false,
      matched: 0,
      total: 0,
      unmatched: [],
      error: `Could not load Puter's model catalog: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  if (!remote.length) {
    return {
      ok: false,
      matched: 0,
      total: 0,
      unmatched: [],
      error: "Puter returned no models. Check your connection and sign-in, then try again."
    }
  }
  return applyPuterCatalogSync(remote)
}

export function effectiveReasoningLevel(model: ModelInfo, requested?: string): string | undefined {
  if (!model.supportsReasoning || model.reasoningLevels.length === 0) return undefined
  return clampReasoningLevel(model.id, requested ?? model.defaultReasoningLevel)
}