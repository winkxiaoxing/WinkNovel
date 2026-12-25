import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  cleanupWorkspaceMaintenance,
  downloadAppBackup,
  formatApiErrorMessage,
  getAppBackupStatus,
  getAppBackupJob,
  getWorkspaceMaintenance,
  inspectAppBackup,
  startAppBackupExport,
  startAppBackupRestore,
} from '../api'
import './DataBackupView.css'

const BROWSER_STATE_PREFIXES = [
  'winknovel:',
  'winknovel-',
  'wink.',
  'wink_',
  'createStudio:',
  'outlineDraft:',
]
const BROWSER_STATE_EXACT = new Set(['theme', 'bookshelf_view_mode', 'bookshelf_shelf_tab'])
const SENSITIVE_KEY_PARTS = ['api_key', 'apikey', 'token', 'secret', 'password', 'license']
const SESSION_STATE_PREFIX = '__wink_session__:'

const CATEGORY_GLYPHS = {
  novels: '文',
  workflows: '流',
  prompts: '词',
  creative_sessions: '稿',
  pet: '宠',
  ai_config: '模',
  browser_state: '态',
  history: '史',
  secrets: '钥',
}

const DEFAULT_CATEGORIES = [
  ['novels', '小说与正文', '书架中的原创/续写小说，以及章节正文、大纲、人物、世界设定和当前写作进度'],
  ['workflows', '工作流与创作资产', '“我的工作流”中的流程、节点连线、变量、素材库、分组和小说绑定'],
  ['prompts', '提示词与提示词工程', '“提示词管理”中的自定义提示词、启用项、分组、提示词工程及 Agent 绑定'],
  ['creative_sessions', '创作过程数据', '初稿生成和大纲共创产生的脑洞会话、问卷草稿、参考资料及导入记录'],
  ['pet', '桌面宠物', '工作流宠物的显示设置、自定义形象、动作帧、动作包和行为配置'],
  ['ai_config', 'AI 与模型配置', '“AI 配置”中的服务商、自定义模型、Agent 模型分配和生成参数（密钥单列）'],
  ['browser_state', '本机草稿与界面状态', '尚未提交的页面草稿、最近打开项、书架视图、面板尺寸和工作区状态'],
  ['history', '历史与运行记录', '“请求记录”中的 Trace、工作流运行历史、日志和章节历史版本'],
  ['secrets', 'API 密钥', '“AI 配置”中保存的自定义模型和旧版接入密钥（AES 加密）'],
].map(([key, title, description]) => ({ key, title, description }))
const ALL_CATEGORY_KEYS = DEFAULT_CATEGORIES.map((category) => category.key)

const MIGRATION_STEPS = [
  { title: '在本机创建备份', detail: '默认全选全部数据，生成 .wnbackup 文件并妥善保存' },
  { title: '带到新环境', detail: '换电脑、重装或升级后，把备份文件复制到新设备' },
  { title: '验证并恢复', detail: '在新设备打开本页，校验通过后恢复，再重启软件' },
]

const POST_RESTORE_CHECKS = [
  '重启 WinkNovel（必须，否则 AI 配置与缓存可能未完全加载）',
  '在「AI 配置」中确认模型与密钥可用；若备份未含密钥，需重新填写',
]

function isMigratableBrowserKey(key = '') {
  const normalized = String(key || '')
  const lower = normalized.toLowerCase()
  if (SENSITIVE_KEY_PARTS.some((part) => lower.includes(part))) return false
  return BROWSER_STATE_EXACT.has(normalized)
    || BROWSER_STATE_PREFIXES.some((prefix) => normalized.startsWith(prefix))
}

function collectBrowserState() {
  const state = {}
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index)
      if (!key || !isMigratableBrowserKey(key)) continue
      const value = window.localStorage.getItem(key)
      if (value != null) state[key] = value
    }
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index)
      if (!key || !isMigratableBrowserKey(key)) continue
      const value = window.sessionStorage.getItem(key)
      if (value != null) state[`${SESSION_STATE_PREFIX}${key}`] = value
    }
  } catch {
    // 磁盘数据仍可正常备份；浏览器隐私模式可能禁止读取 localStorage。
  }
  return state
}

function applyBrowserState(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return 0
  let restored = 0
  try {
    const existingLocal = []
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index)
      if (key && isMigratableBrowserKey(key)) existingLocal.push(key)
    }
    const existingSession = []
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index)
      if (key && isMigratableBrowserKey(key)) existingSession.push(key)
    }
    existingLocal.forEach((key) => window.localStorage.removeItem(key))
    existingSession.forEach((key) => window.sessionStorage.removeItem(key))
    Object.entries(state).forEach(([key, value]) => {
      const isSession = key.startsWith(SESSION_STATE_PREFIX)
      const storageKey = isSession ? key.slice(SESSION_STATE_PREFIX.length) : key
      if (!isMigratableBrowserKey(storageKey)) return
      const storage = isSession ? window.sessionStorage : window.localStorage
      storage.setItem(storageKey, String(value ?? ''))
      restored += 1
    })
  } catch {
    return restored
  }
  return restored
}

function formatBytes(value) {
  const bytes = Number(value) || 0
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = bytes / 1024
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[index]}`
}

function backupFilename(headers = {}) {
  const disposition = String(headers['content-disposition'] || '')
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  if (encoded) {
    try { return decodeURIComponent(encoded) } catch { /* use fallback */ }
  }
  const quoted = disposition.match(/filename="?([^";]+)"?/i)?.[1]
  return quoted || `WinkNovel_Backup_${new Date().toISOString().slice(0, 19).replaceAll(':', '')}.wnbackup`
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function wait(milliseconds) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds))
}

async function waitForBackupJob(jobId, onProgress) {
  if (!jobId) throw new Error('备份任务未创建成功，请重试')
  for (;;) {
    const response = await getAppBackupJob(jobId)
    const job = response.data || {}
    onProgress(job)
    if (job.status === 'done') return job
    if (job.status === 'failed') throw new Error(job.error || '任务执行失败')
    await wait(300)
  }
}

function ProgressPanel({ progress, tone = 'blue' }) {
  if (!progress?.visible) return null
  const value = Math.max(0, Math.min(100, Math.round(Number(progress.value) || 0)))
  return (
    <div className={`data-backup-progress is-${tone}`}>
      <div className="data-backup-progress-head">
        <span>{progress.stage || '正在准备…'}</span>
        <strong>{value}%</strong>
      </div>
      <div className="data-backup-progress-track">
        <span style={{ width: `${value}%` }} />
      </div>
    </div>
  )
}

export default function DataBackupView() {
  const fileRef = useRef(null)
  const [status, setStatus] = useState(null)
  const [statusError, setStatusError] = useState('')
  const [maintenance, setMaintenance] = useState(null)
  const [maintenanceMessage, setMaintenanceMessage] = useState('')
  const [cleaningWorkspace, setCleaningWorkspace] = useState(false)
  const [selectedCategories, setSelectedCategories] = useState(() => [...ALL_CATEGORY_KEYS])
  const [exportPassword, setExportPassword] = useState('')
  const [exportPasswordAgain, setExportPasswordAgain] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportMessage, setExportMessage] = useState('')
  const [exportProgress, setExportProgress] = useState({ visible: false, value: 0, stage: '' })
  const [importFile, setImportFile] = useState(null)
  const [importPassword, setImportPassword] = useState('')
  const [inspection, setInspection] = useState(null)
  const [inspecting, setInspecting] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [restoreConfirmed, setRestoreConfirmed] = useState(false)
  const [importMessage, setImportMessage] = useState('')
  const [restoreResult, setRestoreResult] = useState(null)
  const [restoreProgress, setRestoreProgress] = useState({ visible: false, value: 0, stage: '' })

  const loadStatus = useCallback(async () => {
    setStatusError('')
    try {
      const response = await getAppBackupStatus()
      setStatus(response.data || null)
    } catch (error) {
      setStatusError(formatApiErrorMessage(error, '无法读取备份范围'))
    }
  }, [])

  const loadMaintenance = useCallback(async () => {
    try {
      const response = await getWorkspaceMaintenance()
      setMaintenance(response.data || null)
    } catch {
      setMaintenance(null)
    }
  }, [])

  const refreshStatus = useCallback(() => {
    loadStatus()
    loadMaintenance()
  }, [loadMaintenance, loadStatus])

  useEffect(() => { refreshStatus() }, [refreshStatus])

  const cleanupPreview = maintenance?.cleanup_preview
  const cleanupCandidateCount = Number(cleanupPreview?.candidate_count) || 0
  const cleanupCandidateBytes = Number(cleanupPreview?.candidate_bytes) || 0

  const handleWorkspaceCleanup = async () => {
    if (!cleanupCandidateCount || cleaningWorkspace) return
    const confirmed = window.confirm(
      `将清理 ${cleanupCandidateCount} 项旧快照、追踪或临时数据，预计释放 ${formatBytes(cleanupCandidateBytes)}。小说正文和当前状态不会被删除。是否继续？`,
    )
    if (!confirmed) return
    setCleaningWorkspace(true)
    setMaintenanceMessage('')
    try {
      const response = await cleanupWorkspaceMaintenance()
      const result = response.data || {}
      const removed = Number(result.items?.length) || 0
      const failed = Number(result.failed?.length) || 0
      setMaintenanceMessage(
        failed
          ? `已清理 ${removed} 项，另有 ${failed} 项未能清理，可重新统计后重试。`
          : `空间维护完成：已清理 ${removed} 项，释放 ${formatBytes(result.candidate_bytes)}。`,
      )
      await Promise.all([loadStatus(), loadMaintenance()])
    } catch (error) {
      setMaintenanceMessage(formatApiErrorMessage(error, '空间维护失败，现有创作数据未被修改'))
    } finally {
      setCleaningWorkspace(false)
    }
  }

  const includeSecrets = selectedCategories.includes('secrets')
  const isFullMigration = selectedCategories.length === ALL_CATEGORY_KEYS.length
  const missingSecrets = selectedCategories.includes('ai_config') && !includeSecrets
  const exportPasswordValid = useMemo(() => (
    !includeSecrets
    || (
      exportPassword.length >= Number(status?.minimum_password_length || 8)
      && exportPassword === exportPasswordAgain
    )
  ), [exportPassword, exportPasswordAgain, includeSecrets, status?.minimum_password_length])

  const backupCategories = status?.categories?.length ? status.categories : DEFAULT_CATEGORIES
  const omittedTitles = useMemo(
    () => backupCategories
      .filter((category) => !selectedCategories.includes(category.key))
      .map((category) => category.title),
    [backupCategories, selectedCategories],
  )

  const toggleCategory = (key) => {
    setSelectedCategories((current) => {
      const selected = new Set(current)
      if (selected.has(key)) {
        selected.delete(key)
        if (key === 'ai_config') selected.delete('secrets')
      } else {
        selected.add(key)
        if (key === 'secrets') selected.add('ai_config')
      }
      return ALL_CATEGORY_KEYS.filter((item) => selected.has(item))
    })
    setExportMessage('')
    setExportProgress({ visible: false, value: 0, stage: '' })
  }

  const toggleAllCategories = () => {
    setSelectedCategories(
      selectedCategories.length === ALL_CATEGORY_KEYS.length ? [] : [...ALL_CATEGORY_KEYS],
    )
    setExportMessage('')
    setExportProgress({ visible: false, value: 0, stage: '' })
  }

  const selectFullMigration = () => {
    setSelectedCategories([...ALL_CATEGORY_KEYS])
    setExportMessage('')
    setExportProgress({ visible: false, value: 0, stage: '' })
  }

  const handleExport = async () => {
    if (status?.busy) {
      setExportMessage('正在生成或试运行，请结束任务后再创建备份。')
      return
    }
    if (!exportPasswordValid) {
      setExportMessage(`包含 API 密钥时，两次密码必须一致且不少于 ${status?.minimum_password_length || 8} 位。`)
      return
    }
    if (!selectedCategories.length) {
      setExportMessage('请至少选择一项需要备份的数据。')
      return
    }
    setExporting(true)
    setExportMessage('')
    setExportProgress({ visible: true, value: 1, stage: '正在创建备份任务' })
    try {
      const startResponse = await startAppBackupExport({
        includeHistory: selectedCategories.includes('history'),
        includeSecrets,
        password: includeSecrets ? exportPassword : '',
        browserState: selectedCategories.includes('browser_state') ? collectBrowserState() : {},
        selectedCategories,
      })
      const jobId = startResponse.data?.job_id
      const job = await waitForBackupJob(jobId, (next) => {
        setExportProgress({
          visible: true,
          value: Number(next.progress) || 0,
          stage: next.stage || '正在生成备份',
        })
      })
      setExportProgress({ visible: true, value: 95, stage: '备份已生成，正在下载到本机' })
      const response = await downloadAppBackup(jobId, (event) => {
        const ratio = event.total ? event.loaded / event.total : 0.5
        setExportProgress({
          visible: true,
          value: 95 + Math.round(Math.max(0, Math.min(1, ratio)) * 5),
          stage: '备份已生成，正在下载到本机',
        })
      })
      saveBlob(response.data, backupFilename(response.headers))
      const secretsPacked = Boolean(job.result?.secrets_included)
      setExportProgress({ visible: true, value: 100, stage: '备份已完成并下载' })
      setExportMessage(
        `备份已下载到本机${
          includeSecrets
            ? (secretsPacked ? '，API 密钥已加密写入' : '，当前未检测到可迁移的 API 密钥')
            : '，未包含 API 密钥'
        }。请妥善保管该文件；换机或升级后在本页「验证并恢复」。`,
      )
      await loadStatus()
    } catch (error) {
      setExportProgress((current) => ({ ...current, visible: true, stage: '备份失败' }))
      setExportMessage(formatApiErrorMessage(error, '备份生成失败，现有数据未被修改'))
    } finally {
      setExporting(false)
    }
  }

  const runInspection = async (file = importFile, password = importPassword) => {
    if (!file) return
    const verifyingPassword = Boolean(String(password || '').trim())
    setInspecting(true)
    setRestoreResult(null)
    setRestoreConfirmed(false)
    setImportMessage('')
    // 仅在首次选择文件时清空校验结果；验证密码失败时保留完整性校验结果。
    if (!verifyingPassword) setInspection(null)
    try {
      const response = await inspectAppBackup(file, password)
      setInspection(response.data || null)
      if (response.data?.password_required && !response.data?.password_verified) {
        setImportMessage('文件完整性已通过；请输入备份密码，验证加密的 API 密钥。')
      } else {
        setImportMessage('文件、清单和逐项哈希校验通过，可以进入恢复。')
      }
    } catch (error) {
      if (verifyingPassword) {
        setInspection((current) => (
          current?.valid
            ? { ...current, password_verified: false }
            : current
        ))
      } else {
        setInspection(null)
      }
      setImportMessage(formatApiErrorMessage(error, '备份校验失败，不会写入任何数据'))
    } finally {
      setInspecting(false)
    }
  }

  const handleFile = (file) => {
    setImportFile(file || null)
    setInspection(null)
    setImportPassword('')
    setRestoreConfirmed(false)
    setRestoreResult(null)
    setRestoreProgress({ visible: false, value: 0, stage: '' })
    setImportMessage('')
    if (file) runInspection(file, '')
  }

  const openBackupPicker = () => {
    if (fileRef.current) fileRef.current.value = ''
    fileRef.current?.click()
  }

  const canRestore = Boolean(
    importFile
    && inspection?.valid
    && (!inspection.password_required || inspection.password_verified)
    && restoreConfirmed
    && !status?.busy,
  )

  const handleRestore = async () => {
    if (!canRestore) return
    setRestoring(true)
    setImportMessage('')
    setRestoreProgress({ visible: true, value: 1, stage: '正在上传备份文件' })
    try {
      const startResponse = await startAppBackupRestore(
        importFile,
        importPassword,
        (event) => {
          const ratio = event.total ? event.loaded / event.total : 0.5
          setRestoreProgress({
            visible: true,
            value: 1 + Math.round(Math.max(0, Math.min(1, ratio)) * 9),
            stage: '正在上传备份文件',
          })
        },
      )
      const jobId = startResponse.data?.job_id
      const job = await waitForBackupJob(jobId, (next) => {
        setRestoreProgress({
          visible: true,
          value: 10 + Math.round((Number(next.progress) || 0) * 0.9),
          stage: next.stage || '正在安全恢复',
        })
      })
      const result = job.result || {}
      const browserItems = result.browser_state_included
        ? applyBrowserState(result.browser_state)
        : 0
      setRestoreResult(result)
      setRestoreProgress({ visible: true, value: 100, stage: '恢复完成，可用性复检通过' })
      setImportMessage(
        `恢复和可用性复检均已通过${browserItems ? `，同时恢复 ${browserItems} 项本机草稿与界面状态` : ''}。请立即重启 WinkNovel 后再继续创作。`,
      )
    } catch (error) {
      setRestoreProgress((current) => ({ ...current, visible: true, stage: '恢复失败，当前数据已保留' }))
      setImportMessage(formatApiErrorMessage(
        error,
        '恢复失败；系统已自动回滚，当前数据未被替换',
      ))
    } finally {
      setRestoring(false)
    }
  }

  const inspectionCategories = (inspection?.categories || []).filter((category) => category.included)
  const inspectionMissingSecrets = Boolean(
    inspection?.valid
    && !inspection.secrets_included
    && inspectionCategories.some((category) => category.key === 'ai_config'),
  )

  return (
    <div className="data-backup-page">
      <header className="data-backup-header">
        <div>
          <div className="data-backup-title-row">
            <h2>数据备份与迁移</h2>
            <span className="data-backup-ready-dot">可验证恢复</span>
          </div>
          <p>
            用于换电脑、版本升级或数据恢复：一次打包创作数据与软件状态，在新环境校验通过后恢复到备份时的状态。
          </p>
        </div>
        <div className="data-backup-overview">
          <span><strong>{status?.novel_count ?? '—'}</strong> 个小说项目</span>
          <i />
          <span><strong>{status?.file_count ?? '—'}</strong> 个数据文件</span>
          <i />
          <span><strong>{status ? formatBytes(status.estimated_bytes) : '—'}</strong> 预计体积</span>
          {cleanupCandidateCount > 0 && (
            <>
              <i />
              <span><strong>{formatBytes(cleanupCandidateBytes)}</strong> 可清理</span>
              <button
                type="button"
                className="data-backup-refresh"
                disabled={cleaningWorkspace || status?.busy}
                onClick={handleWorkspaceCleanup}
              >
                {cleaningWorkspace ? '正在清理…' : '安全清理'}
              </button>
            </>
          )}
          <button type="button" className="data-backup-refresh" onClick={refreshStatus}>重新统计</button>
        </div>
      </header>

      <section className="data-backup-guide" aria-label="迁移流程">
        {MIGRATION_STEPS.map((step, index) => (
          <div className="data-backup-guide-step" key={step.title}>
            <span className="data-backup-guide-num">{index + 1}</span>
            <div>
              <strong>{step.title}</strong>
              <small>{step.detail}</small>
            </div>
          </div>
        ))}
      </section>

      <section className="data-backup-reminders" aria-label="重要提醒">
        <div className="data-backup-reminder is-ok">
          <span className="data-backup-reminder-icon">✓</span>
          <div>
            <strong>会完整迁移的内容</strong>
            <small>小说正文、工作流、提示词、创作过程、宠物、AI 配置、本机草稿、历史记录，以及可选的加密 API 密钥。</small>
          </div>
        </div>
        <div className="data-backup-reminder is-warn">
          <span className="data-backup-reminder-icon">!</span>
          <div>
            <strong>不会随备份迁移</strong>
            <small>操作系统环境变量中的密钥不会写入迁移包。</small>
          </div>
        </div>
        <div className="data-backup-reminder is-info">
          <span className="data-backup-reminder-icon">i</span>
          <div>
            <strong>恢复后必须重启</strong>
            <small>写入前会做哈希与结构校验，失败自动回滚；成功后需重启软件，配置才会全部生效。</small>
          </div>
        </div>
      </section>

      {statusError && <div className="data-backup-alert is-error">{statusError}</div>}
      {maintenanceMessage && <div className="data-backup-alert">{maintenanceMessage}</div>}
      {status?.busy && (
        <div className="data-backup-alert is-warning">检测到生成、试运行或数据迁移任务，新的备份与恢复暂时锁定。</div>
      )}

      <div className="data-backup-actions">
        <section className="data-backup-card">
          <div className="data-backup-card-head">
            <span className="data-backup-step">1</span>
            <div>
              <h3>创建备份</h3>
              <p>换机或升级前在此打包。推荐保持「完整迁移」全选，确保新电脑可恢复到打包时的状态。</p>
            </div>
          </div>

          <div className="data-backup-range-head">
            <div>
              <strong>选择备份范围</strong>
              <span>
                已选择 {selectedCategories.length} / {backupCategories.length} 项
                {isFullMigration ? ' · 完整迁移' : ' · 部分迁移'}
              </span>
            </div>
            <div className="data-backup-range-actions">
              {!isFullMigration && (
                <button type="button" className="data-backup-select-all is-primary" onClick={selectFullMigration}>
                  推荐：完整迁移
                </button>
              )}
              <button type="button" className="data-backup-select-all" onClick={toggleAllCategories}>
                {selectedCategories.length === ALL_CATEGORY_KEYS.length ? '取消全选' : '全选'}
              </button>
            </div>
          </div>

          {!isFullMigration && selectedCategories.length > 0 && (
            <div className="data-backup-inline-tip is-warning">
              当前为部分备份，未包含：{omittedTitles.join('、') || '无'}。
              换电脑时若缺少小说、工作流、提示词或密钥，新环境将无法恢复到完整状态。
            </div>
          )}
          {missingSecrets && (
            <div className="data-backup-inline-tip is-warning">
              已选择 AI 配置但未包含 API 密钥：新电脑需重新填写密钥，否则无法直接调用模型。
            </div>
          )}
          {includeSecrets && (
            <div className="data-backup-inline-tip is-info">
              密钥将单独加密写入迁移包。请设置可记住的密码；丢失密码后仍可恢复其他数据，但密钥无法解密。
            </div>
          )}

          <div className="data-backup-category-grid is-selectable">
            {backupCategories.map((category) => {
              const checked = selectedCategories.includes(category.key)
              return (
                <label className={`data-backup-category${checked ? ' is-checked' : ' is-off'}`} key={category.key}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={exporting}
                    onChange={() => toggleCategory(category.key)}
                  />
                  <span className="data-backup-category-icon">{CATEGORY_GLYPHS[category.key] || '数'}</span>
                  <span className="data-backup-category-copy">
                    <strong>{category.title}</strong>
                    <small>{category.description}</small>
                  </span>
                  <span className={`data-backup-category-state${checked ? '' : ' is-off'}`}>
                    {checked ? (category.key === 'secrets' ? '加密备份' : '将备份') : '不备份'}
                  </span>
                </label>
              )
            })}
          </div>

          {includeSecrets && (
            <div className="data-backup-passwords">
              <label>
                <span>备份密码</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={exportPassword}
                  onChange={(event) => setExportPassword(event.target.value)}
                  placeholder={`至少 ${status?.minimum_password_length || 8} 位，用于恢复备份时使用`}
                />
              </label>
              <label>
                <span>再次输入</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={exportPasswordAgain}
                  onChange={(event) => setExportPasswordAgain(event.target.value)}
                />
              </label>
            </div>
          )}

          <ProgressPanel progress={exportProgress} />
          <button
            type="button"
            className="btn-primary data-backup-action"
            disabled={exporting || status?.busy || !exportPasswordValid || !selectedCategories.length}
            onClick={handleExport}
          >
            {exporting ? '正在逐项打包…' : (isFullMigration ? '创建完整迁移包并下载' : '创建并下载备份')}
          </button>
          {exportMessage && (
            <p className={`data-backup-message${exportProgress.value === 100 && !exporting ? ' is-success' : ''}`}>
              {exportMessage}
            </p>
          )}
        </section>

        <section className="data-backup-card">
          <div className="data-backup-card-head">
            <span className="data-backup-step">2</span>
            <div>
              <h3>验证并恢复</h3>
              <p>在新电脑、升级后或需要回退时使用。先校验完整性；确认前不会删除当前数据。</p>
            </div>
          </div>

          <input
            ref={fileRef}
            type="file"
            accept=".wnbackup,.zip,application/zip"
            hidden
            onChange={(event) => handleFile(event.target.files?.[0] || null)}
          />
          <button type="button" className="data-backup-file-picker" onClick={openBackupPicker}>
            <span className="data-backup-file-icon">↑</span>
            <span>
              <strong>{importFile?.name || '选择 .wnbackup 迁移包'}</strong>
              <small>{importFile ? formatBytes(importFile.size) : '选择后立即校验哈希，不会立刻写入'}</small>
            </span>
          </button>

          {inspection?.password_required && (
            <div className="data-backup-password-check">
              <label>
                <span>备份密码</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  value={importPassword}
                  onChange={(event) => setImportPassword(event.target.value)}
                  placeholder="用于解密 API 密钥"
                />
              </label>
              <button type="button" className="btn-ghost" disabled={inspecting || !importPassword} onClick={() => runInspection()}>
                验证密码
              </button>
            </div>
          )}

          {inspection?.valid && (
            <>
              <div className="data-backup-inspection">
                <div><span>创建时间</span><strong>{inspection.created_at || '未知'}</strong></div>
                <div><span>小说项目</span><strong>{inspection.summary?.novel_count ?? 0}</strong></div>
                <div><span>数据规模</span><strong>{inspection.summary?.file_count ?? 0} 个 / {formatBytes(inspection.summary?.uncompressed_bytes)}</strong></div>
                <div><span>API 密钥</span><strong>{inspection.secrets_included ? '已加密包含' : '未包含'}</strong></div>
                <div><span>项目结构</span><strong>{inspection.readiness?.ready ? '已验证可恢复' : '恢复前复检'}</strong></div>
                <div><span>本机草稿与界面</span><strong>{inspection.browser_state_included ? '已包含' : '旧版备份未包含'}</strong></div>
              </div>
              <div className="data-backup-import-range">
                <span>此备份将恢复以下模块</span>
                <div>
                  {inspectionCategories.map((category) => (
                    <strong key={category.key}>{category.title}</strong>
                  ))}
                </div>
              </div>
              {inspectionMissingSecrets && (
                <div className="data-backup-inline-tip is-warning">
                  此备份含 AI 配置但不含密钥：恢复后本机原有密钥会保留（若有）；新电脑上通常仍需重新填写 API 密钥。
                </div>
              )}
            </>
          )}

          {inspection?.warnings?.length > 0 && (
            <details className="data-backup-warnings" open>
              <summary>迁移注意事项（{inspection.warnings.length}）— 请阅读后再恢复</summary>
              <ul>
                {inspection.warnings.map((warning, index) => (
                  <li key={`${index}-${warning}`}>{warning}</li>
                ))}
              </ul>
            </details>
          )}

          {inspection?.valid && (!inspection.password_required || inspection.password_verified) && (
            <>
              <div className="data-backup-checklist">
                <span className="data-backup-checklist-title">恢复成功后请依次确认</span>
                <ol>
                  {POST_RESTORE_CHECKS.map((item) => <li key={item}>{item}</li>)}
                </ol>
              </div>
              <label className="data-backup-confirm">
                <input type="checkbox" checked={restoreConfirmed} onChange={(event) => setRestoreConfirmed(event.target.checked)} />
                <span>我确认恢复此备份。系统会先创建当前状态的保护备份，再执行替换与可用性复检；失败将自动回滚。</span>
              </label>
            </>
          )}

          <ProgressPanel progress={restoreProgress} tone="purple" />
          <button
            type="button"
            className="btn-primary data-backup-action is-restore"
            disabled={!canRestore || restoring}
            onClick={handleRestore}
          >
            {restoring ? '正在恢复并复检…' : '恢复到此备份'}
          </button>

          {(inspecting || importMessage) && (
            <p className={`data-backup-message${restoreResult?.restart_required ? ' is-success' : ''}`}>
              {inspecting ? '正在校验文件清单和每个文件的完整性…' : importMessage}
            </p>
          )}
          {restoreResult?.restart_required && (
            <div className="data-backup-restart">
              <strong>恢复已完成并复检通过</strong>
              <span>请立即关闭并重新打开 WinkNovel，然后按上方清单检查 AI 配置和模型连通性。</span>
            </div>
          )}
        </section>
      </div>

      <section className="data-backup-assurance">
        <div>
          <span className="data-backup-assurance-icon">✓</span>
          <span><strong>恢复不是简单解压</strong><small>导入前校验文件哈希，写入前检查小说、工作流、提示词工程和配置结构。</small></span>
        </div>
        <div>
          <span className="data-backup-assurance-icon">↶</span>
          <span><strong>失败自动回滚</strong><small>先创建导入前保护备份；任何写入或复检异常都会恢复原状态。</small></span>
        </div>
        <div className="is-limit">
          <span className="data-backup-assurance-icon">!</span>
          <span><strong>新设备仍需手动处理</strong><small>如未包含加密密钥，请在新设备重新填写 API Key。</small></span>
        </div>
      </section>
    </div>
  )
}
