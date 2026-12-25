import { useCallback, useEffect, useRef, useState, memo } from 'react'
import ChapterPlotHintBar from './ChapterPlotHintBar'
import ChapterAgentChat from './ChapterAgentChat'
import NovelStructureNav from './NovelStructureNav'
import NovelWorkbenchShell from './NovelWorkbenchShell'

function ChaptersWorkbench({
  novelName,
  outlineVolumes,
  volumeOutlines,
  blockOutlines,
  writtenChapterNumbers,
  navVolKey,
  navBlockIndex,
  selectedChapter,
  onNavSelectVolume,
  onNavSelectBlock,
  onNavSelectChapter,
  onGoToPlotPlan,
  onOpenPlotPanel,
  plotPlanPanel,
  contentRef,
  getChapterTitle,
  currentChapterWordCount,
  showChapterFinalizePrompt,
  logicCheckEnabled,
  handleFinalizeChapter,
  isFinalizingChapter,
  isGenControlsDisabled,
  editingText,
  editorSyncVersion,
  chapterEditorDraftRef,
  chapterContent,
  canInterruptCurrentWrite,
  handleInterruptAndFinalize,
  isInterruptFinalizing,
  showRefreshStateMemoryBtn,
  handleRefreshStateMemory,
  isRefreshingStateMemory,
  isGenerateBusy,
  hasUnsavedChange,
  handleSaveContent,
  savingContent,
  saveMsg,
  refineError,
  isLogicRecheckBusy,
  genStage,
  refineRunning,
  refineDone,
  refineText,
  refinePromptLabel,
  refinePromptSource,
  writerPromptLabel,
  writerPromptSource,
  activeRefineChapter,
  running,
  textareaRef,
  handleCenterAiGenerate,
  setEditingText,
  setHasUnsavedChange,
  handleSaveContentOnBlur,
  // chapter agent
  onReplaceWithRefine,
  onOpenRefineCompare,
  onRefinePromptUpdated,
  onWriterPromptUpdated,
  refineCompareModal,
  aiGenerateModal,
  latestChapterNumber,
  onCreateBlankChapter,
  addBlankDisabled,
  canDeleteChapter,
  onDeleteChapter,
  onApplyPlanFields,
  onSystemWrite,
  onChapterWriteStart,
  onChapterWriteEnd,
  onSystemRefine,
  onPrepareLogicCheck,
  onLogicCheckDone,
  onLogicCheckError,
  onPrepareStateUpdate,
  onStateUpdateDone,
  onStateUpdateError,
  onSystemStateUpdate,
  ensurePlotPlan,
  agentMaps,
  activeWorkflowId = '',
}) {
  const [localText, setLocalText] = useState(editingText || '')
  const lastChapterRef = useRef(selectedChapter)
  const lastEditorSyncVersionRef = useRef(editorSyncVersion)
  const isFocusedRef = useRef(false)
  const chapterAgentRef = useRef(null)
  const [agentQuickActions, setAgentQuickActions] = useState([])

  const syncEditorDraftRef = useCallback((text) => {
    if (chapterEditorDraftRef) chapterEditorDraftRef.current = text
  }, [chapterEditorDraftRef])

  const handleAgentQuickActionsChange = useCallback((actions) => {
    setAgentQuickActions(Array.isArray(actions) ? actions : [])
  }, [])

  useEffect(() => {
    if (editorSyncVersion !== lastEditorSyncVersionRef.current) {
      lastEditorSyncVersionRef.current = editorSyncVersion
      lastChapterRef.current = selectedChapter
      const next = editingText || ''
      setLocalText(next)
      syncEditorDraftRef(next)
      return
    }
    if (selectedChapter !== lastChapterRef.current) {
      lastChapterRef.current = selectedChapter
      const next = editingText || ''
      setLocalText(next)
      syncEditorDraftRef(next)
      return
    }
    const shouldSync = running || !isFocusedRef.current || !hasUnsavedChange
    if (shouldSync) {
      const next = editingText || ''
      setLocalText(next)
      syncEditorDraftRef(next)
    }
  }, [
    selectedChapter,
    editingText,
    editorSyncVersion,
    running,
    hasUnsavedChange,
    syncEditorDraftRef,
  ])

  const displayText = localText

  return (
    <>
      <NovelWorkbenchShell
        left={(
          <NovelStructureNav
            scope="chapter"
            outlineVolumes={outlineVolumes}
            volumeOutlines={volumeOutlines}
            blockOutlines={blockOutlines}
            writtenChapters={writtenChapterNumbers}
            latestChapter={latestChapterNumber}
            selectedVolKey={navVolKey}
            selectedBlockIndex={navBlockIndex}
            selectedChapter={selectedChapter}
            getChapterTitle={getChapterTitle}
            onSelectVolume={onNavSelectVolume}
            onSelectBlock={onNavSelectBlock}
            onSelectChapter={onNavSelectChapter}
            onGoToPlotPlan={onGoToPlotPlan}
            canDeleteChapter={canDeleteChapter}
            onDeleteChapter={onDeleteChapter}
            headerActions={onCreateBlankChapter ? (
              <button
                type="button"
                className="novel-structure-nav__head-btn"
                onClick={onCreateBlankChapter}
                disabled={addBlankDisabled}
                title="在所有已规划章节之后添加空白章"
                aria-label="新建空白章"
              >
                +
              </button>
            ) : null}
          />
        )}
        center={(
          <div className="workbench-center-card" ref={contentRef}>
            {selectedChapter ? (
              <>
                <div className="workbench-center-head">
                  <div className="workbench-center-head-main">
                    <h3 className="workbench-center-title">
                      第{selectedChapter}章
                      {getChapterTitle(selectedChapter) && (
                        <span className="workbench-center-title-meta"> · {getChapterTitle(selectedChapter)}</span>
                      )}
                      <span className="workbench-center-title-meta"> · {currentChapterWordCount} 字</span>
                    </h3>
                    <div className="workbench-center-actions">
                      <button
                        type="button"
                        className="btn-small btn-primary"
                        onClick={handleCenterAiGenerate}
                        disabled={isGenControlsDisabled}
                      >
                        AI 生成
                      </button>
                      {showChapterFinalizePrompt && (
                        <button
                          type="button"
                          className="btn-small btn-primary"
                          onClick={handleFinalizeChapter}
                          disabled={isFinalizingChapter || isGenControlsDisabled || !(displayText || chapterContent).trim()}
                        >
                          {isFinalizingChapter ? '处理中…' : logicCheckEnabled ? '执行检验和状态更新' : '执行状态更新'}
                        </button>
                      )}
                      {canInterruptCurrentWrite && (
                        <button type="button" className="btn-small btn-danger-sm" onClick={handleInterruptAndFinalize} disabled={isInterruptFinalizing}>
                          {isInterruptFinalizing ? '处理中…' : '打断并后处理'}
                        </button>
                      )}
                      {showRefreshStateMemoryBtn && (
                        <button type="button" className="btn-small btn-ghost" onClick={handleRefreshStateMemory} disabled={isRefreshingStateMemory || isFinalizingChapter || isGenerateBusy || isInterruptFinalizing}>
                          {isRefreshingStateMemory ? '更新中…' : '更新状态记忆'}
                        </button>
                      )}
                      {hasUnsavedChange && (
                        <button
                          type="button"
                          className="btn-small btn-primary"
                          onClick={() => handleSaveContent(localText)}
                          disabled={savingContent}
                        >
                          {savingContent ? '保存中...' : '保存修改'}
                        </button>
                      )}
                    </div>
                  </div>
                  {agentQuickActions.length > 0 && (
                    <div className="workbench-center-agent-quick" aria-label="Agent 快捷指令">
                      <span className="workbench-center-agent-quick-label">Agent</span>
                      <div className="workbench-center-agent-quick-strip" role="list">
                        {agentQuickActions.map((q) => (
                          <button
                            key={q.key}
                            type="button"
                            role="listitem"
                            className="workbench-center-agent-quick-chip"
                            disabled={q.disabled}
                            title={q.prompt || q.label}
                            onClick={() => chapterAgentRef.current?.applyQuickAction(q)}
                          >
                            {q.icon ? (
                              <span className="workbench-center-agent-quick-chip-icon" aria-hidden="true">{q.icon}</span>
                            ) : null}
                            <span>{q.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <ChapterPlotHintBar
                  chapterNum={selectedChapter}
                  blockOutlines={blockOutlines}
                  onOpenPanel={onOpenPlotPanel}
                />
                {showChapterFinalizePrompt && (
                  <div className="chapter-pending-notice" role="note" style={{ margin: '10px 18px 0' }}>
                    <span className="chapter-pending-notice-icon" aria-hidden>!</span>
                    <p className="chapter-pending-notice-text">
                      正文完成后请点击
                      <strong>{logicCheckEnabled ? '「执行检验和状态更新」' : '「执行状态更新」'}</strong>
                    </p>
                  </div>
                )}
                {(saveMsg || refineError || isRefreshingStateMemory || isLogicRecheckBusy || (refineRunning && activeRefineChapter !== selectedChapter)) && (
                  <div className="workbench-hint-row">
                    {saveMsg && <span className="chapter-title-hint chapter-title-hint--ok">{saveMsg}</span>}
                    {refineError && <span className="chapter-title-hint chapter-title-hint--err">{refineError}</span>}
                    {isRefreshingStateMemory && <span className="chapter-title-hint">状态记忆更新中…</span>}
                    {isLogicRecheckBusy && <span className="chapter-title-hint">{genStage || '逻辑检验中…'}</span>}
                    {activeRefineChapter != null && activeRefineChapter !== selectedChapter && refineRunning && (
                      <span className="chapter-title-hint">第{activeRefineChapter}章润色进行中</span>
                    )}
                  </div>
                )}
                <div className="workbench-editor">
                  <textarea
                    ref={textareaRef}
                    className="content-editor"
                    value={displayText}
                    readOnly={isRefreshingStateMemory || isLogicRecheckBusy || running}
                    onFocus={() => { isFocusedRef.current = true }}
                    onChange={(e) => {
                      if (isRefreshingStateMemory || isLogicRecheckBusy || running) return
                      const next = e.target.value
                      setLocalText(next)
                      syncEditorDraftRef(next)
                      setHasUnsavedChange(true)
                    }}
                    onBlur={() => {
                      isFocusedRef.current = false
                      setEditingText(localText)
                      syncEditorDraftRef(localText)
                      if (hasUnsavedChange) handleSaveContentOnBlur(localText)
                    }}
                    rows={25}
                    placeholder={running ? '正在生成正文...' : '在此输入或粘贴章节正文'}
                  />
                </div>
              </>
            ) : (
              <div className="workbench-center-empty">← 从左侧选择章节开始阅读或创作</div>
            )}
          </div>
        )}
        right={(
          <ChapterAgentChat
            ref={chapterAgentRef}
            novelName={novelName}
            selectedChapter={selectedChapter}
            volKey={navVolKey}
            blockIndex={navBlockIndex}
            onApplyPlanFields={onApplyPlanFields}
            onSystemWrite={onSystemWrite}
            onWriteStart={onChapterWriteStart}
            onWriteEnd={onChapterWriteEnd}
            onSystemRefine={onSystemRefine}
            onPrepareLogicCheck={onPrepareLogicCheck}
            onLogicCheckDone={onLogicCheckDone}
            onLogicCheckError={onLogicCheckError}
            onPrepareStateUpdate={onPrepareStateUpdate}
            onStateUpdateDone={onStateUpdateDone}
            onStateUpdateError={onStateUpdateError}
            onSystemStateUpdate={onSystemStateUpdate}
            ensurePlotPlan={ensurePlotPlan}
            refineRunning={refineRunning && activeRefineChapter === selectedChapter}
            refineDone={refineDone && activeRefineChapter === selectedChapter}
            refineText={activeRefineChapter === selectedChapter ? refineText : ''}
            onReplaceWithRefine={onReplaceWithRefine}
            onOpenRefineCompare={onOpenRefineCompare}
            onRefinePromptUpdated={onRefinePromptUpdated}
            onWriterPromptUpdated={onWriterPromptUpdated}
            chapterSnapshot={String(displayText || chapterContent || '').trim()}
            refinePromptLabel={refinePromptLabel}
            refinePromptSource={refinePromptSource}
            writerPromptLabel={writerPromptLabel}
            writerPromptSource={writerPromptSource}
            isGenControlsDisabled={isGenControlsDisabled}
            isLogicRecheckBusy={isLogicRecheckBusy}
            isRefreshingStateMemory={isRefreshingStateMemory}
            savingContent={savingContent}
            running={running}
            agentMaps={agentMaps}
            activeWorkflowId={activeWorkflowId}
            onQuickActionsChange={handleAgentQuickActionsChange}
          />
        )}
      />
      {plotPlanPanel}
      {refineCompareModal}
      {aiGenerateModal}
    </>
  )
}

export default memo(ChaptersWorkbench)
