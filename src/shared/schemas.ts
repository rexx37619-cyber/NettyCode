import { z } from 'zod'

export const reasoningLevelSchema = z.enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

export const settingsPatchSchema = z
  .object({
    providerId: z.string().trim().min(1).max(100).optional(),
    baseUrl: z.string().url().max(500).optional(),
    modelId: z.string().trim().min(1).max(200).optional(),
    route: z.enum(['chat_completions', 'responses']).optional(),
    theme: z.enum(['dark', 'light']).optional(),
    reasoningLevel: reasoningLevelSchema.optional(),
    showReasoning: z.boolean().optional(),
    workspaceRoot: z.string().max(1000).optional(),
    permissionMode: z.enum(['ask', 'auto-edit', 'plan', 'auto', 'bypass']).optional(),
    profile: z
      .object({
        displayName: z.string().max(80).optional(),
        handle: z.string().max(120).optional(),
        avatarColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        instructions: z.string().max(20_000).optional()
      })
      .strict()
      .optional(),
    viewDensity: z.enum(['verbose', 'normal', 'summary']).optional(),
    followSystemTheme: z.boolean().optional(),
    fontSize: z.number().int().min(11).max(20).optional(),
    readingWidth: z.number().int().min(560).max(1100).optional(),
    reducedMotion: z.boolean().optional(),
    memory: z
      .object({
        projectMemory: z.boolean().optional(),
        chatMemory: z.boolean().optional(),
        autoMemory: z.boolean().optional()
      })
      .strict()
      .optional(),
    typographyMode: z.enum(['claude', 'all-serif', 'custom']).optional(),
    customFont: z.string().max(200).optional(),
    projects: z
      .array(
        z
          .object({
            id: z.string().min(1).max(80),
            name: z.string().min(1).max(80),
            instructions: z.string().max(20_000),
            folder: z.string().max(1000),
            knowledgeFiles: z.array(z.string().max(500)).max(30).optional(),
            providerId: z.string().max(100).optional(),
            modelId: z.string().max(200).optional()
          })
          .strict()
      )
      .max(60)
      .optional(),
    activeProjectId: z.string().max(80).optional(),
    mcpServers: z
      .array(
        z
          .object({
            id: z.string().min(1).max(80),
            name: z.string().min(1).max(80),
            transport: z.enum(['stdio', 'http']),
            command: z.string().max(500).optional(),
            args: z.array(z.string().max(500)).max(30).optional(),
            env: z
              .record(z.string().min(1).max(200), z.string().max(2000))
              .refine((value) => Object.keys(value).length <= 30, 'Too many environment variables')
              .optional(),
            url: z.string().max(800).optional(),
            enabled: z.boolean(),
            /** Cloud-synced servers stay disabled until the local user trusts them on this PC. */
            pendingTrust: z.boolean().optional()
          })
          .strict()
      )
      .max(30)
      .optional(),
    nativeConnectors: z
      .object({
        roblox: z
          .object({
            enabled: z.boolean().optional(),
            transport: z.enum(['stdio', 'http']).optional(),
            url: z
              .string()
              .trim()
              .max(800)
              .refine((value) => /^https?:\/\//i.test(value), 'Roblox Studio endpoint must start with http:// or https://')
              .optional(),
            pack: z.boolean().optional()
          })
          .strict()
          .optional(),
        blender: z
          .object({
            enabled: z.boolean().optional(),
            command: z.string().trim().max(1000).optional(),
            args: z.array(z.string().max(500)).max(20).optional(),
            env: z
              .record(z.string().min(1).max(200), z.string().max(1000))
              .refine((value) => Object.keys(value).length <= 20, 'Too many environment variables')
              .optional(),
            pack: z.boolean().optional()
          })
          .strict()
          .optional()
      })
      .strict()
      .optional(),
    disabledPlugins: z.array(z.string().max(100)).max(100).optional(),
    disabledSkills: z.array(z.string().max(100)).max(200).optional(),
    recentsOpen: z.boolean().optional(),
    language: z.enum(['en', 'es', 'fr', 'de', 'pt', 'ja', 'zh']).optional(),
    disabledTools: z.array(z.string().max(80)).max(400).optional(),
    fallbacks: z
      .array(
        z
          .object({
            providerId: z.string().trim().min(1).max(100),
            modelId: z.string().trim().min(1).max(200)
          })
          .strict()
      )
      .max(6)
      .optional(),
    fallbackChain: z.boolean().optional()
  })
  .strict()

const headersSchema = z.record(z.string().min(1).max(200), z.string().max(4000)).refine((value) => Object.keys(value).length <= 30, 'Too many headers')

export const providerConfigPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    pinned: z.boolean().optional(),
    baseUrl: z.string().max(500).optional(),
    modelId: z.string().max(200).optional(),
    route: z.enum(['chat_completions', 'responses']).optional(),
    extraHeaders: headersSchema.optional(),
    contextWindow: z.number().int().min(0).max(100_000_000).optional(),
    maxOutputTokens: z.number().int().min(0).max(10_000_000).optional(),
    modelsCache: z.array(z.string().max(300)).max(1000).optional()
  })
  .strict()

export const customProviderSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    protocol: z.enum(['openai-compatible', 'anthropic-messages', 'google-gemini']),
    baseUrl: z.string().url().max(500),
    modelId: z.string().trim().max(200).optional(),
    apiKey: z.string().trim().max(20_000).optional(),
    headers: headersSchema.optional(),
    contextWindow: z.number().int().min(0).max(100_000_000).optional(),
    maxOutputTokens: z.number().int().min(0).max(10_000_000).optional()
  })
  .strict()

export const providerKeySchema = z.object({
  id: z.string().trim().min(1).max(100),
  apiKey: z.string().trim().max(20_000)
})

export const providerIdSchema = z.string().trim().min(1).max(100)

const contextPinSchema = z
  .object({
    path: z.string().min(1).max(500),
    kind: z.enum(['file', 'folder'])
  })
  .strict()

const toolCallRecordSchema = z
  .object({
    id: z.string().min(1).max(200),
    name: z.string().min(1).max(100),
    arguments: z.string().max(500_000),
    summary: z.string().max(2000).optional(),
    status: z.enum(['running', 'awaiting-approval', 'approved', 'denied', 'done', 'error']),
    result: z.string().max(500_000).optional(),
    images: z
      .array(z.object({ mimeType: z.string().max(80), data: z.string().max(3_000_000) }).strict())
      .max(8)
      .optional()
  })
  .strict()

const chatMessageSchema = z
  .object({
    id: z.string().min(1).max(100),
    role: z.enum(['user', 'assistant']),
    content: z.string().max(1_000_000),
    reasoning: z.string().max(1_000_000).optional(),
    reasoningDetails: z.unknown().optional(),
    turnId: z.string().max(100).optional(),
    toolCalls: z.array(toolCallRecordSchema).max(100).optional(),
    createdAt: z.string()
  })
  .strict()

export const chatRequestSchema = z
  .object({
    messages: z
      .array(chatMessageSchema)
      .min(1)
      .max(500),
    providerId: z.string().trim().min(1).max(100).optional(),
    modelId: z.string().trim().min(1).max(200).optional(),
    reasoningLevel: reasoningLevelSchema.optional(),
    workspaceRoot: z.string().max(1000).optional(),
    pins: z.array(contextPinSchema).max(50).optional(),
    mode: z.enum(['chat', 'agent']).optional()
  })
  .strict()

export const pinsSchema = z.array(contextPinSchema).max(50)

export const approvalResponseSchema = z
  .object({
    approvalId: z.string().uuid(),
    choice: z.enum(['once', 'session', 'deny']),
    selectedHunks: z.array(z.number().int().min(0).max(10_000)).max(2000).optional()
  })
  .strict()

export const streamIdSchema = z.string().uuid()
export const apiKeySchema = z.string().trim().min(1).max(20_000)

const tokenUsageSchema = z
  .object({
    promptTokens: z.number().int().min(0),
    completionTokens: z.number().int().min(0),
    reasoningTokens: z.number().int().min(0).optional(),
    cachedTokens: z.number().int().min(0).optional(),
    totalTokens: z.number().int().min(0)
  })
  .strict()

const chatErrorInfoSchema = z
  .object({
    message: z.string().max(4000),
    detail: z.string().max(8000).optional(),
    code: z.string().max(200).optional(),
    status: z.number().int().optional(),
    providerId: z.string().max(100).optional(),
    modelId: z.string().max(200).optional(),
    hint: z.string().max(2000).optional(),
    elapsedMs: z.number().int().min(0).optional()
  })
  .strict()

export const sessionMessageSchema = z
  .object({
    id: z.string().min(1).max(100),
    role: z.enum(['user', 'assistant']),
    content: z.string().max(1_000_000),
    reasoning: z.string().max(1_000_000).optional(),
    reasoningDetails: z.unknown().optional(),
    toolCalls: z.array(toolCallRecordSchema).max(100).optional(),
    turnId: z.string().max(100).optional(),
    createdAt: z.string().max(64),
    // Presentation metadata kept with a persisted session (stripped before chat:start).
    elapsedMs: z.number().int().min(0).optional(),
    outcome: z.enum(['done', 'stopped', 'failed']).optional(),
    error: chatErrorInfoSchema.optional(),
    usage: tokenUsageSchema.optional()
  })
  .strict()

/** Full session record — used to validate cloud-synced session files and backups. */
export const sessionRecordSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().max(200),
    createdAt: z.string().max(64),
    updatedAt: z.string().max(64),
    modelId: z.string().max(200).optional(),
    reasoningLevel: reasoningLevelSchema.optional(),
    workspaceRoot: z.string().max(1000).optional(),
    mode: z.enum(['chat', 'agent']).optional(),
    messages: z.array(sessionMessageSchema).max(1000),
    totalUsage: tokenUsageSchema.optional()
  })
  .strict()

export const sessionSaveSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().max(200).optional(),
    messages: z.array(sessionMessageSchema).max(1000),
    modelId: z.string().max(200).optional(),
    reasoningLevel: reasoningLevelSchema.optional(),
    workspaceRoot: z.string().max(1000).optional(),
    mode: z.enum(['chat', 'agent']).optional(),
    totalUsage: tokenUsageSchema.optional()
  })
  .strict()

export const tabsUiSchema = z
  .object({
    tabs: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            sessionId: z.string().uuid(),
            title: z.string().max(200)
          })
          .strict()
      )
      .max(30),
    activeTabId: z.string().uuid().nullable()
  })
  .strict()

/* ---------------- Accounts, Google auth & cloud sync IPC input schemas ---------------- */

/** Google account ids are `google-` + `sha256(sub).slice(0, 24)` (never the raw subject id). */
const accountIdSchema = z.string().trim().min(1).max(40).regex(/^(local-default|google-[a-f0-9]{24})$/)

export const authSignOutSchema = z
  .object({
    forgetDevice: z.boolean().optional(),
    deleteLocalData: z.boolean().optional()
  })
  .strict()

export const authMigrationSchema = z
  .object({
    accountId: accountIdSchema,
    choice: z.enum(['merge', 'fresh'])
  })
  .strict()

export const authAccountIdSchema = accountIdSchema

export const authClientIdSchema = z
  .string()
  .trim()
  .max(400)
  .transform((value) => {
    // Tolerate credentials pasted with surrounding double/single quotes; never accept inner whitespace.
    let text = value.trim()
    for (let i = 0; i < 3; i += 1) {
      if (text.length >= 2 && ((text[0] === '"' && text[text.length - 1] === '"') || (text[0] === "'" && text[text.length - 1] === "'"))) {
        text = text.slice(1, -1).trim()
      } else {
        break
      }
    }
    return text
  })
  .pipe(
    z
      .string()
      .max(200)
      .regex(/^[A-Za-z0-9._-]*$/, 'Google Client IDs only contain letters, digits, dots, dashes and underscores.')
  )
  .nullable()

export const syncSettingsPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    chats: z.boolean().optional(),
    settings: z.boolean().optional(),
    providers: z.boolean().optional(),
    mcp: z.boolean().optional(),
    keySync: z.boolean().optional()
  })
  .strict()

export const keyVaultActionSchema = z
  .object({
    action: z.enum(['enable', 'disable', 'unlock', 'lock', 'rewrap']),
    passphrase: z.string().min(12).max(400).optional()
  })
  .strict()

export const deleteCloudBackupSchema = z
  .object({
    confirm: z.literal('DELETE CLOUD BACKUP')
  })
  .strict()

export const sessionExportSchema = z
  .object({
    id: z.string().uuid(),
    format: z.enum(['md', 'json'])
  })
  .strict()

export const sessionRenameSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().min(1).max(200)
  })
  .strict()

export const terminalCreateSchema = z
  .object({
    cols: z.number().int().min(2).max(500),
    rows: z.number().int().min(2).max(300)
  })
  .strict()

export const terminalResizeSchema = z
  .object({
    id: z.string().uuid(),
    cols: z.number().int().min(2).max(500),
    rows: z.number().int().min(2).max(300)
  })
  .strict()

export const terminalWriteSchema = z.string().max(65_536)
export const chatSteerSchema = z.object({ streamId: z.string().uuid(), text: z.string().trim().min(1).max(4000) }).strict()
export const rewindSchema = z.object({ turnId: z.string().min(1).max(100), mode: z.enum(['code', 'conversation', 'both']) }).strict()
export const skillNameSchema = z.string().regex(/^[a-z0-9][a-z0-9-_]{1,80}$/i)
export const skillUpdateSchema = z.object({ name: skillNameSchema, body: z.string().max(30_000) }).strict()
export const searchKeySchema = z
  .object({
    provider: z.enum(['brave', 'tavily', 'exa', 'serper']),
    key: z.string().trim().min(8).max(500).regex(/^[A-Za-z0-9_\-.]+$/)
  })
  .strict()

export const puterModelSlugSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    puterModelId: z
      .string()
      .trim()
      .max(200)
      .regex(/^[A-Za-z0-9_.:/\-~]*$/, 'Model IDs may contain letters, digits and . : / _ - ~ only')
  })
  .strict()

export const puterModelReasoningSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    enabled: z.boolean().nullable()
  })
  .strict()

export const connectorStatusQuerySchema = z
  .object({
    refresh: z.boolean().optional(),
    id: z.enum(['roblox-studio', 'blender']).optional()
  })
  .strict()

export const nativeConnectorIdSchema = z.enum(['roblox-studio', 'blender'])