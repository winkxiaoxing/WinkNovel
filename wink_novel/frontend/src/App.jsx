import { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react'
import NovelList from './components/NovelList'
import CreateNovelPickerModal from './components/CreateNovelPickerModal'
import HomeLanding from './components/HomeLanding'
import ThemePicker from './components/ThemePicker'
import { RefineConfirmModal } from './components/RefineModal'
import AppNoticeHost from './components/common/AppNoticeHost'
import AppErrorBoundary from './components/common/AppErrorBoundary'
import { APP_NAVIGATE_EVENT, showAppError } from './appNotice'
import ExternalRefineStudio from './components/ExternalRefineStudio'
import { listNovels, getGatewayInfo } from './api'
import { readAppNav, saveAppNav } from './appNavPersist'
import { resolveThemeId, THEME_BY_ID, themeHasBgImage, getThemeCategory } from './themes'
import { safeStorageGet, safeStorageSet } from './safeStorage'
import './App.css'
import './themes.css'
import './theme-components.css'
import './workbench.css'
import './create-studio.css'

const CreateNovelStudio = lazy(() => import('./components/CreateNovelStudio'))
const NovelDetail = lazy(() => import('./components/NovelDetail'))
const AiConfig = lazy(() => import('./components/AiConfig'))
const PromptConfig = lazy(() => import('./components/PromptConfig'))
const TraceViewer = lazy(() => import('./components/TraceViewer'))
const DataBackupView = lazy(() => import('./components/DataBackupView'))
const DeconstructContinueStudio = lazy(() => import('./components/DeconstructContinueStudio'))
const WorkflowStudio = lazy(() => import('./features/workflow/WorkflowStudio'))
const WritingTipsView = lazy(() => import('./components/WritingTipsView'))

function ViewFallback() {
  return <div className="empty-state" style={{ padding: '48px 24px' }}>加载中…</div>
}

function resolveInitialAppState() {
  const saved = readAppNav()
  if (!saved) {
    return { view: 'home', bookshelfTab: 'original', novelName: '' }
  }
  return {
    view: saved.view,
    bookshelfTab: saved.bookshelfTab || 'original',
    novelName: saved.novelName || '',
  }
}

export default function App() {
  const initialNav = resolveInitialAppState()
  const [novels, setNovels] = useState([])
  const [view, setView] = useState(initialNav.view)
  const [selectedNovel, setSelectedNovel] = useState(null)
  const [bookshelfTab, setBookshelfTab] = useState(initialNav.bookshelfTab)
  const [pendingNovelName, setPendingNovelName] = useState(initialNav.novelName)
  const [showCreatePicker, setShowCreatePicker] = useState(false)
  const [theme, setTheme] = useState(() => resolveThemeId(safeStorageGet('theme', '')))
  const [hasModels, setHasModels] = useState(true)
  const [modelsChecked, setModelsChecked] = useState(false)
  const [modelSetupPrompt, setModelSetupPrompt] = useState(false)
  const [promptSection, setPromptSection] = useState('writer')
  const initialNavigationRef = useRef({ pendingNovelName })
  const continueLeaveGuardRef = useRef(null)

  const openPrompts = (section = 'writer') => {
    setPromptSection(section === 'refine' ? 'refine' : 'writer')
    setView('prompts')
  }

  const refreshModelsStatus = useCallback(async () => {
    try {
      const { data } = await getGatewayInfo()
      setHasModels(Boolean(data?.options?.length))
    } catch (error) {
      showAppError(error, '暂时无法检查 AI 配置，现有设置未更改', {
        id: 'gateway-config-check-error',
        title: 'AI 配置状态读取失败',
        actionLabel: '重试',
        onAction: refreshModelsStatus,
      })
    } finally {
      setModelsChecked(true)
    }
  }, [])

  const updateModelsStatus = useCallback((configured) => {
    setHasModels(configured)
    setModelsChecked(true)
  }, [])

  const setupRequired = modelsChecked && !hasModels

  useEffect(() => {
    const def = THEME_BY_ID[theme] ?? THEME_BY_ID.dark
    const root = document.documentElement
    const onHome = view === 'home'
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
    safeStorageSet('theme', theme)
  }, [theme, view])

  const loadNovels = useCallback(async () => {
    try {
      const res = await listNovels()
      const list = res.data.novels || []
      setNovels(list)
      return list
    } catch (error) {
      showAppError(error, '书架加载失败，现有书籍数据未被修改', {
        id: 'bookshelf-load-error',
        title: '书架未加载',
        actionLabel: '重试',
        onAction: loadNovels,
      })
      return []
    }
  }, [])

  useEffect(() => {
    import('./features/workflow/workflowWorkspaceSync')
      .then(({ bootstrapWorkflowWorkspace }) => bootstrapWorkflowWorkspace())
      .catch(() => {
        // 工作流页面会展示具体同步错误；主应用不因附属数据恢复失败而白屏。
      })
  }, [])

  useEffect(() => {
    loadNovels().then((list) => {
      const initialRequest = initialNavigationRef.current
      const targetName = initialRequest.pendingNovelName || ''
      if (!targetName) return
      const available = list || []
      const hit = available.find((n) => (
        String(n?.name || '').trim() === targetName
        || String(n?.display_name || '').trim() === targetName
      ))
      if (hit) setSelectedNovel(hit)
      setPendingNovelName('')
    })
  }, [loadNovels])

  useEffect(() => {
    saveAppNav({
      view,
      novelName: selectedNovel?.name || selectedNovel?.display_name || pendingNovelName || '',
      bookshelfTab,
    })
  }, [view, selectedNovel, pendingNovelName, bookshelfTab])

  useEffect(() => {
    const handleAppNavigation = async (event) => {
      const target = String(event?.detail?.view || '')
      if (target !== 'ai_config' && target !== 'trace') return
      if (view === 'continue') {
        const canLeave = await continueLeaveGuardRef.current?.()
        if (canLeave === false) return
      }
      setView(target)
    }
    window.addEventListener(APP_NAVIGATE_EVENT, handleAppNavigation)
    return () => window.removeEventListener(APP_NAVIGATE_EVENT, handleAppNavigation)
  }, [view])

  useEffect(() => { refreshModelsStatus() }, [refreshModelsStatus])

  useEffect(() => {
    if (!modelsChecked || hasModels || view === 'ai_config') {
      setModelSetupPrompt(false)
      return
    }
    setModelSetupPrompt(true)
  }, [view, modelsChecked, hasModels])

  const openDetail = (novel) => { setSelectedNovel(novel); setView('detail') }
  const openContinue = (novel) => { setSelectedNovel(novel); setView('continue') }
  const backToList = () => {
    setView('list')
    setSelectedNovel(null)
    loadNovels()
  }
  const backToContinueShelf = async () => {
    if (view === 'continue') {
      const canLeave = await continueLeaveGuardRef.current?.()
      if (canLeave === false) return
    }
    setBookshelfTab('continue')
    setView('list')
    setSelectedNovel(null)
    loadNovels()
  }

  const topTabs = [
    { key: 'home', label: '主页' },
    { key: 'tips', label: '写作干货' },
    { key: 'list', label: '书架' },
    { key: 'continue', label: '续写' },
    { key: 'workflow', label: '工作流' },
    { key: 'refine', label: '润色' },
    { key: 'ai_config', label: 'AI配置' },
    { key: 'prompts', label: '提示词' },
    { key: 'trace', label: '请求记录' },
    { key: 'backup', label: '⚙ 数据备份' },
  ]
  const showBackToList = view === 'create' || view === 'detail' || view === 'continue'

  const handleTopTabClick = async (key) => {
    if (key === 'continue') {
      if (selectedNovel && view === 'continue') {
        setView('continue')
      } else if (selectedNovel?.source === 'deconstruct_continue') {
        setView('continue')
      } else {
        setBookshelfTab('continue')
        setView('list')
      }
      return
    }
    if (view === 'continue') {
      const canLeave = await continueLeaveGuardRef.current?.()
      if (canLeave === false) return
    }
    setView(key)
  }

  return (
    <div className={`app ${view === 'home' ? 'app--landing' : ''}`}>
      <AppNoticeHost />
      <header className="app-header">
        <h1 onClick={() => handleTopTabClick('home')}>📖 WinkNovel</h1>
        <div className="app-header-right">
          <nav className="app-tabs">
            {topTabs.map((tab) => {
              const isActive = view === tab.key
                || (tab.key === 'list' && view === 'detail')
                || (tab.key === 'continue' && view === 'continue')
              const isSetupTab = setupRequired && tab.key === 'ai_config'
              return (
                <button
                  key={tab.key}
                  className={`btn-ghost ${isActive || isSetupTab ? 'active' : ''} ${isSetupTab ? 'app-tab--setup-required' : ''}`}
                  onClick={() => handleTopTabClick(tab.key)}
                >
                  {tab.label}
                </button>
              )
            })}
          </nav>
          {view !== 'create' && view !== 'continue' && (
            <button className="btn-primary" onClick={() => setShowCreatePicker(true)}>+ 新建小说</button>
          )}
          {showBackToList && (
            <button
              className="btn-ghost"
              onClick={view === 'continue' ? backToContinueShelf : backToList}
            >
              ← 返回列表
            </button>
          )}
          <ThemePicker theme={theme} onChange={setTheme} />
        </div>
      </header>

      <main className={`app-main ${view === 'home' ? 'app-main--landing' : ''} ${view === 'workflow' ? 'app-main--workflow' : ''}`}>
        <AppErrorBoundary>
        {view === 'home' && (
          <HomeLanding
            theme={theme}
            onEnterBookshelf={() => setView('list')}
            onOpenTrace={() => setView('trace')}
            onOpenAiConfig={() => setView('ai_config')}
            onOpenPrompts={() => openPrompts('writer')}
            onOpenTips={() => setView('tips')}
          />
        )}
        {view === 'tips' && (
          <Suspense fallback={<ViewFallback />}>
            <WritingTipsView />
          </Suspense>
        )}
        {view === 'list' && (
          <NovelList
            novels={novels}
            initialShelfTab={bookshelfTab}
            onSelect={openDetail}
            onSelectContinue={openContinue}
            onRefresh={loadNovels}
          />
        )}
        {view === 'continue' && selectedNovel && (
          <Suspense fallback={<ViewFallback />}>
            <DeconstructContinueStudio
              novel={selectedNovel}
              onBack={backToContinueShelf}
              onOpenPrompts={() => openPrompts('writer')}
              leaveGuardRef={continueLeaveGuardRef}
            />
          </Suspense>
        )}
        {view === 'continue' && !selectedNovel && (
          <div className="continue-landing empty-state">
            <div className="empty-icon">📝</div>
            <p>续写</p>
            <p className="empty-sub">请先在书架「续写」分栏中新建或选择一本书籍</p>
            <button
              type="button"
              className="btn-primary"
              onClick={() => { setBookshelfTab('continue'); setView('list') }}
            >
              前往书架 · 续写
            </button>
          </div>
        )}
        {view === 'refine' && (
          <ExternalRefineStudio
            onOpenAiConfig={() => setView('ai_config')}
            onOpenPrompts={() => openPrompts('refine')}
          />
        )}
        {view === 'trace' && (
          <Suspense fallback={<ViewFallback />}>
            <TraceViewer />
          </Suspense>
        )}
        {view === 'backup' && (
          <Suspense fallback={<ViewFallback />}>
            <DataBackupView />
          </Suspense>
        )}
        {view === 'ai_config' && (
          <Suspense fallback={<ViewFallback />}>
            <AiConfig
              onBack={backToList}
              setupRequired={setupRequired}
              onModelsChange={updateModelsStatus}
            />
          </Suspense>
        )}
        {view === 'prompts' && (
          <Suspense fallback={<ViewFallback />}>
            <PromptConfig onBack={backToList} initialSection={promptSection} />
          </Suspense>
        )}
        {view === 'workflow' && (
          <Suspense fallback={<ViewFallback />}>
            <WorkflowStudio />
          </Suspense>
        )}
        {view === 'create' && (
          <Suspense fallback={<ViewFallback />}>
            <CreateNovelStudio onSuccess={() => { loadNovels(); setView('list') }} onCancel={backToList} />
          </Suspense>
        )}
        {view === 'detail' && selectedNovel && (
          <Suspense fallback={<ViewFallback />}>
            <NovelDetail
              novel={selectedNovel}
              onBack={backToList}
              onOpenAiConfig={() => setView('ai_config')}
              onOpenPrompts={() => openPrompts('writer')}
              onOpenWorkflowStudio={() => setView('workflow')}
            />
          </Suspense>
        )}
        </AppErrorBoundary>
      </main>

      <CreateNovelPickerModal
        open={showCreatePicker}
        onClose={() => setShowCreatePicker(false)}
        onBuildOutline={() => { setShowCreatePicker(false); setView('create') }}
        onSuccess={() => { setShowCreatePicker(false); loadNovels(); setView('list') }}
      />

      <RefineConfirmModal
        open={modelSetupPrompt}
        title="尚未配置 API Key"
        message="请先在「AI 配置」中填写 API Key，并为全局 Agent 选择模型，否则写作、润色、续写等功能无法正常使用。"
        confirmLabel="前往 AI 配置"
        cancelLabel="稍后再说"
        onConfirm={() => {
          setModelSetupPrompt(false)
          setView('ai_config')
        }}
        onClose={() => setModelSetupPrompt(false)}
      />
    </div>
  )
}
