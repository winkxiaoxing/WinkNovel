import { lazy, Suspense, useEffect, useState } from 'react'
import NovelList from './NovelList'
import HomeLanding from './HomeLanding'
import { listNovels } from '../api'
import { resolveThemeId, THEME_BY_ID, themeHasBgImage, getThemeCategory } from '../themes'
import { safeStorageGet } from '../safeStorage'
import '../App.css'
import '../themes.css'
import '../theme-components.css'
import '../workbench.css'
import '../create-studio.css'
import './series-embed.css'

const NovelDetail = lazy(() => import('./NovelDetail'))
const AiConfig = lazy(() => import('./AiConfig'))
const PromptConfig = lazy(() => import('./PromptConfig'))
const WorkflowStudio = lazy(() => import('../features/workflow/WorkflowStudio'))
const WritingTipsView = lazy(() => import('./WritingTipsView'))

const EMBED_VIEWS = new Set([
  'workbench',
  'list',
  'home',
  'tips_read',
  'prompts',
  'ai_config',
  'workflow',
])

export function getSeriesEmbedView() {
  try {
    const view = new URLSearchParams(window.location.search).get('wink_series_embed')
    return EMBED_VIEWS.has(view) ? view : null
  } catch {
    return null
  }
}

function EmbedFallback() {
  return <div className="series-embed-fallback">加载界面…</div>
}

/**
 * Same-origin shell for series soft slides.
 * Iframe viewport is 1080×1440 so real app layout reflows (not screenshot crop).
 */
export default function SeriesEmbedShell({ view }) {
  const [theme] = useState(() => resolveThemeId(safeStorageGet('theme', '')))
  const [novels, setNovels] = useState([])
  const [novel, setNovel] = useState(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const def = THEME_BY_ID[theme] ?? THEME_BY_ID.dark
    const root = document.documentElement
    const onHome = view === 'home'
    root.setAttribute('data-series-embed', '1')
    root.setAttribute('data-theme', theme)
    root.setAttribute('data-theme-mode', def.mode)
    root.setAttribute('data-theme-category', getThemeCategory(theme))
    root.setAttribute('data-theme-bg', onHome && themeHasBgImage(theme) ? '1' : '0')
    if (onHome) {
      root.setAttribute('data-home-landing', '1')
      root.removeAttribute('data-app-work')
    } else {
      root.removeAttribute('data-home-landing')
      root.setAttribute('data-app-work', '1')
    }
    if (view === 'workflow') {
      root.setAttribute('data-workflow-studio', '1')
    } else {
      root.removeAttribute('data-workflow-studio')
    }
    return () => {
      root.removeAttribute('data-series-embed')
      root.removeAttribute('data-home-landing')
      root.removeAttribute('data-app-work')
      root.removeAttribute('data-workflow-studio')
    }
  }, [theme, view])

  useEffect(() => {
    let cancelled = false
    listNovels()
      .then((res) => {
        if (cancelled) return
        const list = res?.data?.novels || []
        setNovels(list)
        setNovel(list[0] || null)
      })
      .catch(() => {
        if (!cancelled) {
          setNovels([])
          setNovel(null)
        }
      })
      .finally(() => {
        if (!cancelled) setReady(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const noop = () => {}

  return (
    <div className="series-embed-shell" data-embed-view={view}>
      <main className={`series-embed-main${view === 'home' ? ' series-embed-main--landing' : ''}`}>
        {!ready ? <EmbedFallback /> : null}

        {ready && view === 'home' ? (
          <HomeLanding
            theme={theme}
            onEnterBookshelf={noop}
            onOpenTrace={noop}
            onOpenAiConfig={noop}
            onOpenPrompts={noop}
            onOpenTips={noop}
          />
        ) : null}

        {ready && view === 'list' ? (
          <NovelList
            novels={novels}
            initialShelfTab="original"
            onSelect={noop}
            onSelectContinue={noop}
            onRefresh={noop}
          />
        ) : null}

        {ready && view === 'workbench' && novel ? (
          <Suspense fallback={<EmbedFallback />}>
            <NovelDetail
              novel={novel}
              embedded
              onBack={noop}
              onOpenAiConfig={noop}
              onOpenPrompts={noop}
              onOpenWorkflowStudio={noop}
            />
          </Suspense>
        ) : null}

        {ready && view === 'workbench' && !novel ? (
          <div className="series-embed-fallback">
            暂无小说可展示创作界面，请先在书架新建一本。
          </div>
        ) : null}

        {ready && view === 'tips_read' ? (
          <Suspense fallback={<EmbedFallback />}>
            <WritingTipsView seriesEmbed />
          </Suspense>
        ) : null}

        {ready && view === 'prompts' ? (
          <Suspense fallback={<EmbedFallback />}>
            <PromptConfig onBack={noop} initialSection="writer" />
          </Suspense>
        ) : null}

        {ready && view === 'ai_config' ? (
          <Suspense fallback={<EmbedFallback />}>
            <AiConfig onBack={noop} setupRequired={false} />
          </Suspense>
        ) : null}

        {ready && view === 'workflow' ? (
          <Suspense fallback={<EmbedFallback />}>
            <WorkflowStudio />
          </Suspense>
        ) : null}
      </main>
    </div>
  )
}
