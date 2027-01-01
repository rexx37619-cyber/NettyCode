import { ChevronLeft, ChevronRight, UserRoundPlus, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { ReasoningLevel } from '@shared/types'
import { DEFAULT_MODEL_ID } from '@shared/models'
import { defaultReasoningLevel } from '@shared/reasoning/policy'
import { useAppStore } from '../../stores/appStore'
import { useSessionStore } from '../../stores/sessionStore'

type TemplateId = 'journal' | 'repo' | 'coverage' | 'diff'

interface ExploreTemplate {
  id: TemplateId
  title: string
  description: string
  creator: { name: string; color: string }
  surface: string
  previewBg: string
  kind: string
  prompt: string
}

const TEMPLATES: ExploreTemplate[] = [
  {
    id: 'journal',
    title: 'Little Wins',
    description:
      'A tiny desktop journal for collecting the good moments — screenshots, notes and small victories — into one calm, tactile page you can flip through whenever you need proof that things are going well.',
    creator: { name: 'nora', color: '#c98a6a' },
    surface: 'linear-gradient(135deg, #7c3a32 0%, #632a26 55%, #53211f 100%)',
    previewBg: 'linear-gradient(135deg, #4d5a66 0%, #6c6a63 48%, #8a6f5c 100%)',
    kind: 'Interactive artifact',
    prompt:
      'Create a desktop journal artifact called “Little Wins” — a single self-contained local HTML page (no remote assets) with a warm paper layout, sticky-note cards for small wins and a date header. Keep it editable in the workspace.'
  },
  {
    id: 'repo',
    title: 'Repo Explorer Blueprint',
    description:
      'Turn any repository into a readable blueprint: folder map, entry points, how data flows between modules and the three files worth reading first. Ideal for onboarding or returning to a codebase after a break.',
    creator: { name: 'devon', color: '#7c8ba1' },
    surface: 'linear-gradient(135deg, #3f4b5a 0%, #34404f 55%, #2b3542 100%)',
    previewBg: 'linear-gradient(135deg, #2f3945 0%, #3c4756 100%)',
    kind: 'Workflow',
    prompt:
      'Explore this repository and produce a Repo Explorer Blueprint: a folder map, entry points, key modules, how data flows between them and the three files I should read first. Use read-only tools and keep it concise.'
  },
  {
    id: 'coverage',
    title: 'Test Coverage Auditor',
    description:
      'Scan the test suite for untested modules and fragile spots, then get a prioritized plan with the highest-value tests to add first. Nothing runs until you approve the commands.',
    creator: { name: 'ines', color: '#b56a4f' },
    surface: 'linear-gradient(135deg, #8a4a36 0%, #71382a 60%, #5a2c22 100%)',
    previewBg: 'linear-gradient(135deg, #57483d 0%, #6e5a4a 100%)',
    kind: 'Workflow',
    prompt:
      'Audit this repository’s test coverage: find untested or thinly tested modules, rank the highest-value gaps and draft the tests you would add first. Ask before running any command.'
  },
  {
    id: 'diff',
    title: 'Diff Reviewer',
    description:
      'Point Netty at your pending changes and get a review that focuses on real risks — regressions, security issues, missing tests and unclear naming — with concrete, file-specific suggestions.',
    creator: { name: 'tomas', color: '#9a8b62' },
    surface: 'linear-gradient(135deg, #4f4a37 0%, #3f3b2d 60%, #343127 100%)',
    previewBg: 'linear-gradient(135deg, #3a3b3f 0%, #4a4a48 100%)',
    kind: 'Starter template',
    prompt:
      'Review my current changes like a careful senior engineer: flag regressions, security issues, missing tests and unclear naming, and suggest concrete fixes with file paths.'
  }
]

/** Locally drawn miniature previews (pure JSX/CSS — no remote images, CSP-safe). */
function TemplateVisual({ kind, large = false }: { kind: TemplateId; large?: boolean }): React.JSX.Element {
  const cls = `template-visual tv-${kind} ${large ? 'large' : ''}`
  if (kind === 'journal') {
    return (
      <div className={cls}>
        <div className="tv-journal-head">
          <strong>Little Wins</strong>
          <span className="tv-dot" />
        </div>
        <div className="tv-journal-sub">A DESKTOP DIARY FOR THE GOOD MOMENTS</div>
        <div className="tv-book">
          <div className="tv-page left">
            <span className="tv-month">DECEMBER</span>
            <div className="tv-shot warm">
              <span className="tv-shot-avatar" />
              <div>
                <b>First sale</b>
                <i>You made your first sale!</i>
              </div>
            </div>
            <em>TUE 14 — THAT MADE MY WEEK</em>
            <div className="tv-shot cool">
              <span className="tv-shot-avatar" />
              <div>
                <b>Nice message</b>
                <i>From a happy customer</i>
              </div>
            </div>
          </div>
          <div className="tv-page right">
            <div className="tv-sticky">
              <span className="tv-sticky-icon">$</span>
              <div>
                <b>You made your first sale!</b>
                <i>Order #0001</i>
              </div>
            </div>
            <em>TUE 17 — MY FIRST SALE!!</em>
            <div className="tv-add">+ ADD A WIN</div>
          </div>
        </div>
      </div>
    )
  }
  if (kind === 'repo') {
    return (
      <div className={cls}>
        <div className="tv-blueprint-card">
          <div className="tv-card-bar">
            <span>src/</span>
            <span className="tv-chip">blueprint</span>
          </div>
          <div className="tv-tree">
            <div className="tv-tree-row lvl0"><b>▾ src</b><span>18 files</span></div>
            <div className="tv-tree-row lvl1"><b>▸ app</b><span>entry</span></div>
            <div className="tv-tree-row lvl2"><b>main.ts</b><span>starts window</span></div>
            <div className="tv-tree-row lvl1"><b>▸ agent</b><span>core</span></div>
            <div className="tv-tree-row lvl2"><b>loop.ts</b><span>tool rounds</span></div>
            <div className="tv-tree-row lvl1"><b>▸ shared</b><span>types · schemas</span></div>
          </div>
          <div className="tv-flow">
            <span>entry</span>
            <i>→</i>
            <span>loop</span>
            <i>→</i>
            <span>tools</span>
            <i>→</i>
            <span>providers</span>
          </div>
        </div>
        <div className="tv-caption">Read-first files · data flow · folder map</div>
      </div>
    )
  }
  if (kind === 'coverage') {
    return (
      <div className={cls}>
        <div className="tv-cov-card">
          <div className="tv-cov-head">
            <span className="tv-dots"><i /><i /><i /></span>
            <strong>coverage audit</strong>
          </div>
          {[
            ['src/agent/loop.ts', 86, 'good'],
            ['src/shared/diff.ts', 92, 'good'],
            ['src/workspace/search.ts', 61, 'warn'],
            ['src/main/ipc.ts', 38, 'low']
          ].map(([name, pct, tone]) => (
            <div className="tv-cov-row" key={name as string}>
              <span className="tv-cov-file">{name}</span>
              <span className="tv-cov-bar">
                <i className={tone as string} style={{ width: `${pct}%` }} />
              </span>
              <b>{pct}%</b>
            </div>
          ))}
          <div className="tv-cov-next">
            <strong>Next 3 tests</strong>
            <span>1. search: ignore rules</span>
            <span>2. ipc: payload guards</span>
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className={cls}>
      <div className="tv-diff-card">
        <div className="tv-diff-head">
          <span className="tv-dots"><i /><i /><i /></span>
          <strong>changes.diff</strong>
        </div>
        <pre className="tv-diff-code">
          <span className="ctx">@@ -42,7 +42,8 @@ agent/loop.ts</span>
          <span className="ctx">  const wire = await buildWire(</span>
          <span className="del">-   request, settings)</span>
          <span className="add">+   request, settings, restricted,</span>
          <span className="add">+   chatMode)</span>
          <span className="ctx">  // tools follow the mode</span>
        </pre>
        <div className="tv-diff-note">
          <span className="tv-note-dot" />
          <div>
            <b>Risk: mode default</b>
            <i>Thread mode through sessions so Chat never exposes writes.</i>
          </div>
        </div>
      </div>
    </div>
  )
}

interface ModelCard {
  key: string
  title: string
  subtitle: string
  blurb: string
  providerId: string
  modelId: string
  reasoningLevel?: ReasoningLevel
  art: string
  initials: string
  private?: boolean
  maker?: string
  releaseDate?: string
  score?: string
  verified?: boolean
  idOverride?: boolean
  selected: boolean
}

export function ExplorePage(): React.JSX.Element {
  const { openSettings, settings, providers, models, puter, updateSettings, showToast } = useAppStore()
  const [index, setIndex] = useState(0)
  const [preview, setPreview] = useState<ExploreTemplate | null>(null)

  const unlockedPrivate = Boolean(puter?.privateBuild && puter.signedIn && puter.allowed)

  const modelCards = useMemo<ModelCard[]>(() => {
    const currentProvider = settings?.providerId ?? 'tokenrouter'
    const currentModel = settings?.modelId ?? DEFAULT_MODEL_ID
    const currentReasoning = settings?.reasoningLevel
    const cards: ModelCard[] = []

    const defaults: [string, string, string, ReasoningLevel, string][] = [
      ['DeepSeek V4.1 Flash', 'TokenRouter · Free default', 'Balanced everyday model for conversation, code and tool calling.', 'medium', 'terracotta'],
      ['DeepSeek V4.1 Flash · Deep', 'TokenRouter · High reasoning effort', 'Slower, more thorough plans for multi-step changes and tricky bugs.', 'high', 'burgundy'],
      ['DeepSeek V4.1 Flash · Quick', 'TokenRouter · Low reasoning effort', 'Snappy answers for small questions, naming and quick lookups.', 'low', 'olive']
    ]
    for (const [title, subtitle, blurb, level, art] of defaults) {
      cards.push({
        key: `tokenrouter:${level}`,
        title,
        subtitle,
        blurb,
        providerId: 'tokenrouter',
        modelId: DEFAULT_MODEL_ID,
        reasoningLevel: level,
        art,
        initials: 'DS',
        selected: currentProvider === 'tokenrouter' && currentModel === DEFAULT_MODEL_ID && currentReasoning === level
      })
    }
    for (const provider of providers) {
      if (provider.id === 'tokenrouter' || provider.id === 'puter') continue
      if (!provider.configured || provider.config.enabled === false) continue
      const modelId = (provider.config.modelId ?? provider.defaultModel ?? '').trim()
      if (!modelId) continue
      cards.push({
        key: `provider:${provider.id}`,
        title: provider.name,
        subtitle: `${provider.category} · ${modelId.split('/').slice(-1)[0] ?? modelId}`,
        blurb: provider.note?.trim() || `Connected through your configured ${provider.protocol} provider.`,
        providerId: provider.id,
        modelId,
        reasoningLevel: defaultReasoningLevel(modelId),
        art: cards.length % 2 === 0 ? 'slate' : 'amber',
        initials: provider.name
          .split(/\s+/)
          .map((part) => part[0])
          .join('')
          .slice(0, 2)
          .toUpperCase(),
        selected: currentProvider === provider.id && currentModel === modelId
      })
      if (cards.length >= 9) break
    }
    if (unlockedPrivate) {
      const privateModels = models.filter((item) => item.visibility === 'private').slice(0, 24)
      privateModels.forEach((model, index) => {
        cards.push({
          key: `puter:${model.id}`,
          title: model.displayName,
          subtitle: `Puter Private Workspace · ${model.puterModelId ?? 'ID unverified'}`,
          blurb: model.supportsReasoning
            ? `Private Puter model · effort ${model.reasoningLevels.join(' / ')}`
            : 'Private Puter model · reasoning off (override)',
          providerId: 'puter',
          modelId: model.id,
          ...(model.supportsReasoning && model.defaultReasoningLevel ? { reasoningLevel: model.defaultReasoningLevel } : {}),
          art: ['slate', 'burgundy', 'amber', 'olive', 'terracotta'][index % 5],
          initials: model.displayName
            .split(/\s+/)
            .map((part) => part[0])
            .join('')
            .slice(0, 2)
            .toUpperCase(),
          private: true,
          ...(model.maker ? { maker: model.maker } : {}),
          ...(model.releaseDate ? { releaseDate: model.releaseDate } : {}),
          ...(model.score ? { score: model.score } : {}),
          ...(model.verified !== undefined ? { verified: model.verified } : {}),
          ...(model.idOverride ? { idOverride: true } : {}),
          selected: currentProvider === 'puter' && currentModel === model.id
        })
      })
    }
    return cards
  }, [settings?.providerId, settings?.modelId, settings?.reasoningLevel, providers, models, unlockedPrivate])

  const cycle = (step: number): void => {
    setIndex((value) => (value + step + TEMPLATES.length) % TEMPLATES.length)
  }

  const makeYourOwn = async (template: ExploreTemplate): Promise<void> => {
    setPreview(null)
    await useSessionStore.getState().newTab()
    const app = useAppStore.getState()
    app.setCanvasPage('chat')
    app.setComposerDraft(template.prompt)
    app.showToast(`Template loaded into a new session: ${template.title}`)
  }

  const selectModel = async (card: ModelCard): Promise<void> => {
    await updateSettings({
      providerId: card.providerId,
      modelId: card.modelId,
      ...(card.reasoningLevel ? { reasoningLevel: card.reasoningLevel } : {})
    })
    showToast(`Model selected: ${card.title}`)
  }

  return (
    <section className="explore-page" aria-label="Explore">
      <header className="page-head">
        <h1 className="page-title">Explore</h1>
        <button
          className="light-button"
          title="Set up your display name, handle and avatar colour in Settings"
          onClick={() => openSettings(true, 'profile')}
        >
          <UserRoundPlus /> Create profile
        </button>
      </header>

      <div className="explore-carousel" role="region" aria-roledescription="carousel" aria-label="Featured Netty Code templates">
        <div className="explore-viewport">
          <div className="explore-track" style={{ transform: `translateX(-${index * 100}%)` }}>
            {TEMPLATES.map((template, slideIndex) => (
              <div className="explore-slide" key={template.id} aria-hidden={slideIndex !== index}>
                <article className={`explore-hero-card tpl-${template.id}`} style={{ background: template.surface }}>
                  <div className="explore-hero-copy">
                    <span className="explore-hero-kind">{template.kind}</span>
                    <h2>{template.title}</h2>
                    <p>{template.description}</p>
                    <div className="explore-creator">
                      <span className="creator-dot" style={{ background: template.creator.color }} aria-hidden="true">
                        {template.creator.name[0].toUpperCase()}
                      </span>
                      <span>{template.creator.name}</span>
                    </div>
                    <div className="explore-hero-actions">
                      <button className="light-button" onClick={() => setPreview(template)}>
                        Open
                      </button>
                      <button className="ghost-light-button" onClick={() => void makeYourOwn(template)}>
                        Make your own
                      </button>
                    </div>
                  </div>
                  <div className="explore-hero-visual" style={{ background: template.previewBg }}>
                    <TemplateVisual kind={template.id} />
                  </div>
                </article>
              </div>
            ))}
          </div>
        </div>
        <button className="explore-arrow left" aria-label="Previous featured template" onClick={() => cycle(-1)}>
          <ChevronLeft />
        </button>
        <button className="explore-arrow right" aria-label="Next featured template" onClick={() => cycle(1)}>
          <ChevronRight />
        </button>
        <div className="explore-dots" aria-label="Featured templates">
          {TEMPLATES.map((template, dotIndex) => (
            <button
              key={template.id}
              className={dotIndex === index ? 'active' : ''}
              aria-label={`Show ${template.title}`}
              aria-current={dotIndex === index}
              onClick={() => setIndex(dotIndex)}
            />
          ))}
        </div>
      </div>

      <section className="explore-models" aria-label="Meet the models">
        <header className="explore-models-head">
          <h2>Meet the models</h2>
          <p>See what your configured and unlocked models can do.</p>
        </header>
        <div className="model-showcase">
          {modelCards.map((card) => (
            <button
              key={card.key}
              className={`model-showcase-card ${card.selected ? 'selected' : ''}`}
              title={card.private ? 'Private Puter model — click to use it' : 'Click to use this model and reasoning effort'}
              onClick={() => void selectModel(card)}
            >
              <span className={`model-art art-${card.art}`} aria-hidden="true">
                <i />
                <b>{card.initials}</b>
              </span>
              <span className="model-card-body">
                <strong>{card.title}</strong>
                <small>{card.subtitle}</small>
                {card.private && (card.maker || card.releaseDate || card.score || card.verified !== undefined) && (
                  <span className="model-card-meta">
                    {card.maker && <span className="model-tag maker">{card.maker}</span>}
                    {card.releaseDate && <span className="model-tag date">{card.releaseDate}</span>}
                    {card.score && <span className="model-tag score">Score {card.score}</span>}
                    {card.verified ? (
                      <span className="model-tag ok">Verified ID</span>
                    ) : (
                      <span className="model-tag warn">{card.idOverride ? 'Manual slug' : 'ID unverified'}</span>
                    )}
                  </span>
                )}
                <span className="model-blurb">{card.blurb}</span>
              </span>
              <span className="model-card-cta">{card.selected ? 'Selected' : card.private ? 'Unlocked' : 'Use model'}</span>
            </button>
          ))}
        </div>
      </section>

      {preview && (
        <div className="explore-preview-backdrop" onMouseDown={() => setPreview(null)}>
          <article
            className="explore-preview-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`${preview.title} preview`}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="explore-preview-head">
              <div>
                <span className="explore-hero-kind">{preview.kind}</span>
                <h3>{preview.title}</h3>
              </div>
              <button className="icon-button" aria-label="Close preview" onClick={() => setPreview(null)}>
                <X />
              </button>
            </header>
            <div className="explore-preview-stage" style={{ background: preview.previewBg }}>
              <TemplateVisual kind={preview.id} large />
            </div>
            <footer className="explore-preview-foot">
              <div className="explore-preview-text">
                <p>{preview.description}</p>
                <div className="explore-creator">
                  <span className="creator-dot" style={{ background: preview.creator.color }} aria-hidden="true">
                    {preview.creator.name[0].toUpperCase()}
                  </span>
                  <span>{preview.creator.name}</span>
                </div>
              </div>
              <div className="explore-hero-actions">
                <button className="primary-button" onClick={() => void makeYourOwn(preview)}>
                  Make your own
                </button>
                <button className="secondary-button" onClick={() => setPreview(null)}>
                  Close
                </button>
              </div>
            </footer>
          </article>
        </div>
      )}
    </section>
  )
}
