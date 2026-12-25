import { useState } from 'react'
import QuestionnaireForm, { clearQuestionnaireDraft } from './QuestionnaireForm'
import OutlinePreview from './OutlinePreview'
import { confirmAndCreate, formatApiErrorMessage, sseGenerateOutline } from '../api'

// 三个阶段：form → generating → confirm
export default function CreateNovelFlow({ onSuccess, onCancel }) {
  const [stage, setStage] = useState('form')
  const [answers, setAnswers] = useState(null)
  const [logs, setLogs] = useState([])
  const [outline, setOutline] = useState(null)
  const [conversations, setConversations] = useState({})
  const [tmpDir, setTmpDir] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const handleSubmitAnswers = async (formAnswers) => {
    setAnswers(formAnswers)
    setStage('generating')
    setLogs([])
    setError('')

    const stream = sseGenerateOutline(
      formAnswers,
      (event) => {
        if (event.type === 'progress') {
          setLogs((prev) => [...prev, event.message])
        } else if (event.type === 'outline_ready') {
          setOutline(event.data)
          setConversations(event.conversations || {})
          setTmpDir(event.tmp_dir || '')
          setStage('confirm')
        } else if (event.type === 'error') {
          setError(event.message)
          setStage('form')
        }
      },
      (err) => {
        setError('网络错误：' + err.message)
        setStage('form')
      }
    )
    await stream.promise
  }

  const handleConfirm = async () => {
    if (!outline) return
    setSaving(true)
    try {
      // 从大纲中提取书名
      const rawName = outline?.小说信息?.书名 || outline?.书名 || '未命名小说'
      // 去掉书名号
      const novelName = rawName.replace(/[《》]/g, '').trim()
      await confirmAndCreate({ answers, outline, novel_name: novelName, conversations, tmp_dir: tmpDir })
      await clearQuestionnaireDraft()
      onSuccess(novelName)
    } catch (e) {
      setError(formatApiErrorMessage(e, '创建失败'))
      setSaving(false)
    }
  }

  if (stage === 'form') {
    return <QuestionnaireForm onSubmit={handleSubmitAnswers} onCancel={onCancel} error={error} onSuccess={onSuccess} />
  }

  if (stage === 'generating') {
    return (
      <div className="generating-panel">
        <h2>正在生成大纲...</h2>
        <div className="log-box">
          {logs.map((l, i) => <div key={i} className="log-line">⏳ {l}</div>)}
          <div className="log-line blink">▌</div>
        </div>
      </div>
    )
  }

  if (stage === 'confirm') {
    return (
      <OutlinePreview
        outline={outline}
        onConfirm={handleConfirm}
        onRegenerate={() => { setStage('form') }}
        saving={saving}
        error={error}
      />
    )
  }

  return null
}
