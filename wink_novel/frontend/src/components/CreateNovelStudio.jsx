import { useCallback, useEffect, useMemo, useState } from 'react'
import '../create-studio.css'
import { readCreateStudioTab, saveCreateStudioTab } from '../appNavPersist'
import TemplateBuildPanel from './createStudio/TemplateBuildPanel'
import OutlineImportPanel from './createStudio/OutlineImportPanel'
import OutlineCoCreatePanel from './createStudio/OutlineCoCreatePanel'
import {
  readCoCreateDraftId,
  readImportDraftId,
  writeCoCreateDraftId,
  writeImportDraftId,
} from './createStudio/studioDraftUtils'

const VALID_TAB_IDS = ['template', 'import', 'co-create']

const STUDIO_TABS = [
  {
    id: 'template',
    icon: '◇',
    title: '模板构建',
    subtitle: '问卷 + 模板，结构化填空',
    beginner: '适合：有方向，希望被步骤引导',
    kicker: 'Step by Step',
    headline: '从模板出发，把故事骨架填完整',
    desc: '选频道、套模板、分步填写核心设定，然后一键生成总纲。生成失败也没关系——可以只带问卷设定先创建书架。',
    defaultStatus: { label: '问卷进度', value: 0, meta: '填写核心字段后生成大纲' },
  },
  {
    id: 'import',
    icon: '▤',
    title: '导入大纲',
    subtitle: '粘贴 / 拆书，一次性解析',
    beginner: '适合：已有大纲或参考作品',
    kicker: 'Import Once',
    headline: '把现有材料，一次性变成标准大纲',
    desc: '这里是「导入解析」模式：粘贴文本或上传参考书，点一次按钮完成格式化。不需要聊天，也不会像 AI 共创那样多轮对话。',
    defaultStatus: { label: '导入完整度', value: 0, meta: '完成导入解析后显示进度' },
  },
  {
    id: 'co-create',
    icon: '✦',
    title: 'AI 共创',
    subtitle: '多轮对话，边聊边长大纲',
    beginner: '适合：想法还在酝酿，想和 AI 聊出来',
    kicker: 'Co-create Chat',
    headline: '聊着聊着，大纲就长出来了',
    desc: '这里是「对话共创」模式：用自然语言描述脑洞，AI 分块补全世界观、人物和卷结构。适合从零开始，不适合粘贴大段已有大纲。',
    defaultStatus: { label: '分块进度', value: 0, meta: '按 7 个结构块逐步补全' },
  },
]

export default function CreateNovelStudio({ onSuccess }) {
  const [tab, setTab] = useState(() => readCreateStudioTab())
  const [statusByTab, setStatusByTab] = useState({ template: null, import: null, 'co-create': null })
  const [importDraftId, setImportDraftId] = useState(() => readImportDraftId())
  const [coCreateDraftId, setCoCreateDraftId] = useState(() => readCoCreateDraftId())

  const activeTab = VALID_TAB_IDS.includes(tab) ? tab : 'template'

  const activeTabMeta = useMemo(
    () => STUDIO_TABS.find((t) => t.id === activeTab) || STUDIO_TABS[0],
    [activeTab],
  )

  const activeStatus = statusByTab[activeTab] ?? activeTabMeta.defaultStatus

  const handleProgressChange = useCallback((tabId, status) => {
    setStatusByTab((prev) => {
      const nextStatus = status ?? STUDIO_TABS.find((t) => t.id === tabId)?.defaultStatus
      const cur = prev[tabId]
      if (
        cur && nextStatus
        && cur.label === nextStatus.label
        && cur.value === nextStatus.value
        && cur.meta === nextStatus.meta
      ) {
        return prev
      }
      return { ...prev, [tabId]: nextStatus }
    })
  }, [])

  const handleTemplateProgressChange = useCallback(
    (status) => handleProgressChange('template', status),
    [handleProgressChange],
  )
  const handleImportProgressChange = useCallback(
    (status) => handleProgressChange('import', status),
    [handleProgressChange],
  )
  const handleCoCreateProgressChange = useCallback(
    (status) => handleProgressChange('co-create', status),
    [handleProgressChange],
  )

  const handleStudioSuccess = (novelName) => {
    onSuccess?.(novelName)
  }

  const handleImportDraftIdChange = useCallback((draftId) => {
    const id = String(draftId || '').trim()
    setImportDraftId(id)
    writeImportDraftId(id)
  }, [])

  const handleCoCreateDraftIdChange = useCallback((draftId) => {
    const id = String(draftId || '').trim()
    setCoCreateDraftId(id)
    writeCoCreateDraftId(id)
  }, [])

  const handleCoCreateDraftHandoff = useCallback((draftId) => {
    const id = String(draftId || '').trim()
    if (!id) return
    setCoCreateDraftId(id)
    writeCoCreateDraftId(id)
  }, [])

  const switchToCoCreate = useCallback(() => {
    setTab('co-create')
  }, [])

  useEffect(() => {
    if (tab !== activeTab) setTab(activeTab)
  }, [tab, activeTab])

  useEffect(() => {
    saveCreateStudioTab(activeTab)
  }, [activeTab])

  return (
    <div className="create-studio">
      <div className="create-studio-hero">
        <div className="create-studio-hero-main">
          <div className="create-studio-ambient" aria-hidden />
          <div className="create-studio-kicker">
            <span className="create-studio-kicker-dot" aria-hidden />
            {activeTabMeta.kicker}
          </div>
          <h2 className="create-studio-title">{activeTabMeta.headline}</h2>
          <p className="create-studio-desc">{activeTabMeta.desc}</p>
          <div className="create-studio-hero-tags">
            <span className="create-studio-beginner">{activeTabMeta.beginner}</span>
            <span>可先创建，后续补全</span>
            <span>大纲可继续编辑</span>
          </div>
        </div>
        <div className="create-studio-status" aria-live="polite">
          <div className="create-studio-status-top">
            <div>
              <div className="create-studio-status-label">{activeStatus.label}</div>
              <div className="create-studio-status-value">{activeStatus.value}%</div>
            </div>
            <div className="create-studio-status-ring" aria-hidden>
              <span>{Math.min(100, Math.max(0, activeStatus.value))}</span>
            </div>
          </div>
          <div className="create-studio-status-bar" aria-hidden>
            <span style={{ width: `${Math.min(100, Math.max(0, activeStatus.value))}%` }} />
          </div>
          <div className="create-studio-status-meta">{activeStatus.meta}</div>
        </div>
      </div>

      <div className="create-studio-tabs-wrap">
        <div className="create-studio-tabs" role="tablist" aria-label="新建方式">
          {STUDIO_TABS.map((item, index) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={activeTab === item.id}
              className={`create-studio-tab ${activeTab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <span className="create-studio-tab-icon" aria-hidden>{item.icon}</span>
              <span className="create-studio-tab-text">
                <span className="create-studio-tab-index">0{index + 1}</span>
                <span className="create-studio-tab-title">{item.title}</span>
                <span className="create-studio-tab-sub">{item.subtitle}</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      {activeTab === 'template' && (
        <div className="create-studio-panel" role="tabpanel">
          <TemplateBuildPanel
            onSuccess={handleStudioSuccess}
            onProgressChange={handleTemplateProgressChange}
          />
        </div>
      )}

      {activeTab === 'import' && (
        <div className="create-studio-panel" role="tabpanel">
          <OutlineImportPanel
            onSuccess={handleStudioSuccess}
            onProgressChange={handleImportProgressChange}
            onSwitchToCoCreate={switchToCoCreate}
            importDraftId={importDraftId}
            onImportDraftIdChange={handleImportDraftIdChange}
            onCoCreateDraftHandoff={handleCoCreateDraftHandoff}
          />
        </div>
      )}

      {activeTab === 'co-create' && (
        <div className="create-studio-panel" role="tabpanel">
          <OutlineCoCreatePanel
            onSuccess={handleStudioSuccess}
            onProgressChange={handleCoCreateProgressChange}
            coCreateDraftId={coCreateDraftId}
            onCoCreateDraftIdChange={handleCoCreateDraftIdChange}
          />
        </div>
      )}

      {/* {onCancel && (
        <div className="create-studio-return">
          <button type="button" className="btn-ghost" onClick={onCancel}>
            返回书架
          </button>
        </div>
      )} */}
    </div>
  )
}
