import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  PROMPT_SECTION_META,
  buildPromptConfigPatch,
  readCreativePrompt,
  readPromptSections,
} from './workflowAssetConfig'
import { listInputReferences, listMalformedInputReferences } from './workflowInputBindings'

const EXPAND_FIELD_ROWS = {
  input: 14,
  exec: 18,
  output: 12,
}

const PROMPT_SECTION_PRESENTATION = {
  input: {
    index: '01',
    title: '输入说明',
    role: 'system',
    description: '绑定真实连线输入',
  },
  exec: {
    index: '02',
    title: '执行逻辑',
    role: 'user',
    description: '定义任务步骤与判断规则',
  },
  output: {
    index: '03',
    title: '输出说明',
    role: 'user',
    description: '约束交付格式与质量标准',
  },
}

const INPUT_REFERENCE_HIGHLIGHT_PATTERN = /\{\{\s*inputs\.[^{}\n]*(?:\}\}|(?=\n|$))/g
const VALID_INPUT_REFERENCE_PATTERN = /^\{\{\s*inputs\.([a-zA-Z_][a-zA-Z0-9_]{0,63})\s*\}\}$/

function renderInputReferenceHighlights(value, inputVariables) {
  const text = String(value || '')
  const available = new Set((inputVariables || []).map((variable) => variable.key))
  const fragments = []
  let cursor = 0
  for (const match of text.matchAll(INPUT_REFERENCE_HIGHLIGHT_PATTERN)) {
    const index = match.index ?? 0
    if (index > cursor) fragments.push(text.slice(cursor, index))
    const token = match[0]
    const valid = token.match(VALID_INPUT_REFERENCE_PATTERN)
    const state = !valid ? 'invalid' : (available.has(valid[1]) ? 'connected' : 'missing')
    fragments.push(
      <mark key={`${index}:${token}`} className={`wf-prompt-ref-token is-${state}`}>
        {token}
      </mark>,
    )
    cursor = index + token.length
  }
  if (cursor < text.length) fragments.push(text.slice(cursor))
  if (!fragments.length) fragments.push(text || '\u200b')
  if (text.endsWith('\n')) fragments.push('\u200b')
  return fragments
}

function PromptTextareaControl({
  highlightReferences = false,
  inputVariables = [],
  textareaRef = null,
  className = '',
  onScroll,
  ...props
}) {
  const backdropRef = useRef(null)
  if (!highlightReferences) {
    return <textarea ref={textareaRef} className={className} onScroll={onScroll} {...props} />
  }
  const syncScroll = (event) => {
    if (backdropRef.current) {
      backdropRef.current.scrollTop = event.currentTarget.scrollTop
      backdropRef.current.scrollLeft = event.currentTarget.scrollLeft
    }
    onScroll?.(event)
  }
  const expanded = className.includes('wf-prompt-expand-card-body--single')
  return (
    <div className={`wf-prompt-ref-editor ${expanded ? 'is-expanded' : ''}`}>
      <div ref={backdropRef} className="wf-prompt-ref-backdrop" aria-hidden>
        <div className="wf-prompt-ref-highlights">
          {renderInputReferenceHighlights(props.value, inputVariables)}
        </div>
      </div>
      <textarea
        ref={textareaRef}
        className={className}
        onScroll={syncScroll}
        {...props}
      />
    </div>
  )
}

function stopInputKeyBubble(e) {
  e.stopPropagation()
}

function insertReferenceAtSelection(value, selectionStart, selectionEnd, reference) {
  const text = String(value || '')
  const rawStart = Number.isInteger(selectionStart) ? selectionStart : text.length
  const rawEnd = Number.isInteger(selectionEnd) ? selectionEnd : rawStart
  const start = Math.max(0, Math.min(rawStart, text.length))
  const end = Math.max(start, Math.min(rawEnd, text.length))
  const before = text.slice(0, start)
  const after = text.slice(end)
  const prefix = before && !/[\s\n]$/.test(before) ? ' ' : ''
  const suffix = after && !/^[\s\n]/.test(after) ? ' ' : ''
  const inserted = `${prefix}${reference}${suffix}`
  return {
    value: `${before}${inserted}${after}`,
    cursor: start + inserted.length,
  }
}

function PromptSectionTextarea({
  item,
  value,
  disabled,
  onChange,
  onExpand,
  inputVariables = [],
}) {
  const textareaRef = useRef(null)
  const insertReference = (reference) => {
    const textarea = textareaRef.current
    const next = insertReferenceAtSelection(
      value,
      textarea?.selectionStart,
      textarea?.selectionEnd,
      reference,
    )
    onChange?.({ target: { value: next.value } })
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(next.cursor, next.cursor)
    })
  }
  const presentation = PROMPT_SECTION_PRESENTATION[item.field]
  return (
    <section className={`wf-field wf-field--light wf-field--prompt-section wf-field--prompt-section-${item.field}`}>
      <div className="wf-field-prompt-section-head">
        <div className="wf-prompt-section-identity">
          <span className="wf-prompt-section-index">{presentation.index}</span>
          <div>
            <strong>{presentation.title}</strong>
            <span>{presentation.description}</span>
          </div>
        </div>
        <div className="wf-prompt-section-actions">
          <span className="wf-prompt-section-char-count">{String(value || '').length} 字</span>
          <button
            type="button"
            className="wf-field-prompt-expand"
            onClick={onExpand}
            disabled={disabled}
            title={`展开编辑${presentation.title}`}
          >
            <span aria-hidden>⤢</span>
            <span>展开</span>
          </button>
        </div>
      </div>
      <PromptTextareaControl
        textareaRef={textareaRef}
        highlightReferences={item.field === 'input'}
        inputVariables={inputVariables}
        aria-label={presentation.title}
        rows={3}
        placeholder={item.placeholder}
        value={value}
        disabled={disabled}
        onKeyDown={stopInputKeyBubble}
        onChange={onChange}
      />
      {item.field === 'input' && (
        <>
          <p className="wf-prompt-ref-guide">
            引用写法 <code>{'{{inputs.变量名}}'}</code>；运行时在此位置注入真实连线内容。
          </p>
          <div className="wf-prompt-ref-legend" aria-label="局部输入引用高亮说明">
            <span className="is-connected">已连接引用</span>
            <span className="is-missing">未连接引用</span>
            <span className="is-invalid">格式错误</span>
          </div>
        </>
      )}
      {item.field === 'input' && inputVariables.length > 0 && (
        <div className="wf-prompt-input-vars" aria-label="可用局部输入变量">
          <span>插入入线变量</span>
          <div>
            {inputVariables.map((variable) => (
              <button
                key={variable.key}
                type="button"
                disabled={disabled}
                title={`${variable.label} · ${variable.reference}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.preventDefault()
                  insertReference(variable.reference)
                }}
              >
                <strong>{variable.label}</strong>
                <code>{variable.reference}</code>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

export default function WorkflowPromptSectionsField({
  config,
  disabled = false,
  onPatch,
  inputVariables = [],
  expandSubtitle = '',
  expandIcon = '✎',
  inspectorRootRef = null,
}) {
  const [expandField, setExpandField] = useState(null)
  const [draftValue, setDraftValue] = useState('')
  const expandedTextareaRef = useRef(null)
  const configRef = useRef(config)
  configRef.current = config
  const expandOpen = !!expandField
  const editorBox = usePromptEditorBox(expandOpen, inspectorRootRef)
  const sections = useMemo(() => readPromptSections(config), [config])
  const composedLength = readCreativePrompt(config).length
  const referencedInputKeys = useMemo(
    () => listInputReferences(readCreativePrompt(config)),
    [config],
  )
  const missingInputKeys = useMemo(() => {
    const available = new Set(inputVariables.map((variable) => variable.key))
    return referencedInputKeys.filter((key) => !available.has(key))
  }, [inputVariables, referencedInputKeys])
  const malformedInputKeys = useMemo(
    () => listMalformedInputReferences(readCreativePrompt(config)),
    [config],
  )
  const misplacedInputKeys = useMemo(
    () => listInputReferences(`${sections.exec}\n${sections.output}`),
    [sections.exec, sections.output],
  )
  const activeItem = useMemo(
    () => PROMPT_SECTION_META.find((item) => item.field === expandField) || null,
    [expandField],
  )

  useEffect(() => {
    if (!expandField) return
    setDraftValue(String(readPromptSections(configRef.current)[expandField] || ''))
  }, [expandField])

  useEffect(() => {
    if (!expandOpen) return undefined
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setExpandField(null)
    }
    window.addEventListener('keydown', closeOnEscape, true)
    return () => window.removeEventListener('keydown', closeOnEscape, true)
  }, [expandOpen])

  const patchSection = (field, value) => {
    onPatch?.(buildPromptConfigPatch({ ...sections, [field]: value }))
  }

  const closeExpand = (save = true) => {
    if (save && !disabled && expandField) {
      patchSection(expandField, draftValue)
    }
    setExpandField(null)
  }

  const insertDraftReference = (reference) => {
    const textarea = expandedTextareaRef.current
    const next = insertReferenceAtSelection(
      draftValue,
      textarea?.selectionStart,
      textarea?.selectionEnd,
      reference,
    )
    setDraftValue(next.value)
    window.requestAnimationFrame(() => {
      expandedTextareaRef.current?.focus()
      expandedTextareaRef.current?.setSelectionRange(next.cursor, next.cursor)
    })
  }

  const draftCount = String(draftValue || '').length
  const activePresentation = activeItem
    ? PROMPT_SECTION_PRESENTATION[activeItem.field]
    : null

  return (
    <div className="wf-prompt-sections">
      <div className="wf-prompt-payload-map" aria-label="模型消息组装顺序">
        <div className="wf-prompt-payload-stage">
          <span>01</span>
          <strong>全局上下文</strong>
          <code>system</code>
        </div>
        <i aria-hidden>→</i>
        <div className="wf-prompt-payload-stage is-active">
          <span>02</span>
          <strong>连线输入</strong>
          <code>system</code>
        </div>
        <i aria-hidden>→</i>
        <div className="wf-prompt-payload-stage">
          <span>03</span>
          <strong>执行 + 输出</strong>
          <code>user</code>
        </div>
      </div>
      {missingInputKeys.length > 0 && (
        <p className="wf-prompt-input-warning" role="alert">
          未连接的局部输入：{missingInputKeys.map((key) => `{{inputs.${key}}}`).join('、')}
        </p>
      )}
      {malformedInputKeys.length > 0 && (
        <p className="wf-prompt-input-warning" role="alert">
          局部输入变量格式无效：{malformedInputKeys.join('、')}；请用字母或下划线开头，且仅含字母、数字、下划线。
        </p>
      )}
      {misplacedInputKeys.length > 0 && (
        <p className="wf-prompt-input-warning" role="alert">
          建议把局部输入引用移到“输入说明”：{misplacedInputKeys.map((key) => `{{inputs.${key}}}`).join('、')}
        </p>
      )}
      {PROMPT_SECTION_META.map((item) => (
        <PromptSectionTextarea
          key={item.key}
          item={item}
          value={sections[item.field]}
          disabled={disabled}
          onExpand={() => setExpandField(item.field)}
          onChange={(e) => patchSection(item.field, e.target.value)}
          inputVariables={inputVariables}
        />
      ))}
      <div className="wf-prompt-sections-foot">
        <span className="wf-prompt-sections-count">合并后 {composedLength} 字</span>
      </div>

      {expandOpen && activeItem && createPortal(
        <div
          className="wf-prompt-editor-backdrop wink-workflow-scope"
          role="presentation"
          onClick={() => closeExpand(false)}
          style={editorBox?.themeVars || undefined}
        >
          <div
            className={`wf-prompt-editor-panel wf-prompt-editor-panel--single wf-prompt-expand-card--${activeItem.field}`}
            role="dialog"
            aria-modal="true"
            aria-label={`${activePresentation.title}编辑器`}
            style={editorBox ? {
              top: editorBox.top,
              bottom: editorBox.bottom,
              right: editorBox.right,
              width: editorBox.width,
              ...(editorBox.themeVars || {}),
            } : { visibility: 'hidden' }}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="wf-prompt-editor-head">
              <div className="wf-prompt-editor-title">
                <span className="wf-prompt-editor-icon" aria-hidden>{expandIcon}</span>
                <div>
                  <strong>{activePresentation.title}</strong>
                  <span>{expandSubtitle || activePresentation.description}</span>
                </div>
              </div>
              <div className="wf-prompt-editor-head-actions">
                <code className="wf-prompt-editor-role">{activePresentation.role}</code>
                <button
                  type="button"
                  className="wf-prompt-editor-close"
                  onClick={() => closeExpand(false)}
                  aria-label="取消并关闭编辑器"
                  title="取消并关闭"
                >
                  <span aria-hidden>✕</span>
                </button>
              </div>
            </header>

            <div className="wf-prompt-expand-single-body">
              <div className="wf-prompt-expand-card-head">
                <code className="wf-prompt-expand-card-header">{activeItem.header}</code>
                <span className="wf-prompt-expand-card-count">{draftCount} 字</span>
              </div>
              <p className="wf-prompt-expand-card-hint">{activeItem.placeholder}</p>
              {activeItem.field === 'input' && inputVariables.length > 0 && (
                <div className="wf-prompt-input-vars wf-prompt-input-vars--expanded">
                  <span>点击插入真实入线变量</span>
                  <div>
                    {inputVariables.map((variable) => (
                      <button
                        key={variable.key}
                        type="button"
                        disabled={disabled}
                        title={`在光标处插入 ${variable.reference}`}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => insertDraftReference(variable.reference)}
                      >
                        <strong>{variable.label}</strong>
                        <code>{variable.reference}</code>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <PromptTextareaControl
                textareaRef={expandedTextareaRef}
                className="wf-prompt-expand-card-body wf-prompt-expand-card-body--single"
                highlightReferences={activeItem.field === 'input'}
                inputVariables={inputVariables}
                rows={EXPAND_FIELD_ROWS[activeItem.field] || 14}
                value={draftValue}
                disabled={disabled}
                autoFocus
                spellCheck={false}
                placeholder={activeItem.placeholder}
                onKeyDown={stopInputKeyBubble}
                onChange={(e) => setDraftValue(e.target.value)}
              />
            </div>

            <footer className="wf-prompt-editor-foot">
              <div className="wf-prompt-editor-foot-meta">
                <strong>{draftCount} 字</strong>
                <span>内容将在保存后应用到节点</span>
              </div>
              <div className="wf-prompt-editor-foot-actions">
                <button
                  type="button"
                  className="wf-btn-ghost"
                  onClick={() => closeExpand(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="wf-btn-raised"
                  onClick={() => closeExpand(true)}
                >
                  保存并收起
                </button>
              </div>
            </footer>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}

/** 计算单段放大编辑面板定位 */
function usePromptEditorBox(open, inspectorRootRef) {
  const [box, setBox] = useState(null)

  useLayoutEffect(() => {
    if (!open) {
      setBox(null)
      return undefined
    }
    const GAP = 10
    const update = () => {
      const inspector = inspectorRootRef?.current
        || document.querySelector('.wf-workbench > .wf-inspector.is-open, .wf-workbench > aside.wf-inspector')
      const workbench = document.querySelector('.wf-workbench')
      const host = inspector || workbench
      const scope = document.querySelector('.wink-workflow-scope, .wf-studio')
      const themeVars = {}
      if (scope) {
        const cs = getComputedStyle(scope)
        ;[
          '--wf-bg', '--wf-surface', '--wf-elevated', '--wf-border',
          '--wf-text', '--wf-text-muted', '--wf-accent',
          '--bg-base', '--bg-surface', '--bg-elevated',
          '--text-primary', '--text-secondary',
        ].forEach((key) => {
          const val = cs.getPropertyValue(key).trim()
          if (val) themeVars[key] = val
        })
      }
      if (!host) {
        setBox({
          top: 16,
          bottom: 16,
          right: 16,
          width: Math.min(560, window.innerWidth - 32),
          themeVars,
        })
        return
      }
      const rect = host.getBoundingClientRect()
      const right = Math.max(GAP, window.innerWidth - rect.left + GAP)
      const maxWidth = Math.max(300, rect.left - GAP * 2 - 12)
      setBox({
        top: Math.max(12, rect.top),
        bottom: Math.max(12, window.innerHeight - rect.bottom),
        right,
        width: Math.min(560, maxWidth),
        themeVars,
      })
    }
    update()
    window.addEventListener('resize', update)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    if (inspectorRootRef?.current) ro?.observe(inspectorRootRef.current)
    return () => {
      window.removeEventListener('resize', update)
      ro?.disconnect()
    }
  }, [open, inspectorRootRef])

  return box
}
