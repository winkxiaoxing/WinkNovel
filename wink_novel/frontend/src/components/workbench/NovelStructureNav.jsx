import { useEffect, useMemo, useRef, useState, memo } from 'react'
import {
  buildNovelStructureNav,
  findLatestLocation,
  parseChapterNumFromLabel,
} from '../../novelStructureNav'
import { chapterPlanUiStatus } from '../../planWorkbenchUtils'

const SCOPE_LABEL = {
  chapter: '新建章节',
  plan: '剧情规划',
  trace: '状态追踪',
  memory: '记忆系统',
}

function NovelStructureNav({
  scope = 'chapter',
  outlineVolumes = {},
  volumeOutlines = {},
  blockOutlines = {},
  writtenChapters = [],
  latestChapter = null,
  selectedVolKey = '',
  selectedBlockIndex = null,
  selectedChapter = null,
  getChapterTitle,
  onSelectVolume,
  onSelectBlock,
  onSelectChapter,
  onGoToPlotPlan,
  headerActions = null,
  canDeleteChapter,
  onDeleteChapter,
  canDeleteVolume,
  onDeleteVolume,
  canDeleteBlock,
  onDeleteBlock,
  canDeleteChapterPlan,
  onDeleteChapterPlan,
  providedNavTree = null,
}) {
  const navTree = useMemo(
    () => providedNavTree || buildNovelStructureNav({
        outlineVolumes,
        volumeOutlines,
        blockOutlines,
        writtenChapters,
        scope,
      }),
    [providedNavTree, outlineVolumes, volumeOutlines, blockOutlines, writtenChapters, scope],
  )
  const planStatusByChapter = useMemo(() => {
    const cards = new Map()
    for (const outline of Object.values(blockOutlines || {})) {
      for (const card of Array.isArray(outline?.章节列表) ? outline.章节列表 : []) {
        const chapterNum = parseChapterNumFromLabel(card?.章节号)
        if (chapterNum && !cards.has(chapterNum)) cards.set(chapterNum, card)
      }
    }
    const statuses = new Map()
    cards.forEach((card, chapterNum) => {
      statuses.set(chapterNum, chapterPlanUiStatus(card, false))
    })
    return statuses
  }, [blockOutlines])

  const [openVols, setOpenVols] = useState(() => new Set())
  const [openBlocks, setOpenBlocks] = useState(() => new Set())
  const initRef = useRef(false)
  const collapsedVolsRef = useRef(new Set())
  const collapsedBlocksRef = useRef(new Set())

  useEffect(() => {
    if (initRef.current) return
    if (!navTree.volumes.length) return
    const { volKey, blockIndex } = findLatestLocation(navTree, latestChapter)
    if (!volKey) return
    setOpenVols(new Set([volKey]))
    if (blockIndex != null) setOpenBlocks(new Set([`${volKey}#${blockIndex}`]))
    initRef.current = true
  }, [navTree, latestChapter])

  const pruneBlocksForVol = (volKey) => {
    setOpenBlocks((prev) => {
      const next = new Set()
      for (const k of prev) {
        if (k.startsWith(`${volKey}#`)) next.add(k)
      }
      return next
    })
  }

  // 切换卷时手风琴：只展开当前卷，避免打开第二卷时第一卷仍展开
  useEffect(() => {
    if (!selectedVolKey) return
    if (collapsedVolsRef.current.has(selectedVolKey)) return
    setOpenVols(new Set([selectedVolKey]))
    pruneBlocksForVol(selectedVolKey)
    if (selectedBlockIndex != null) {
      const bk = `${selectedVolKey}#${selectedBlockIndex}`
      if (!collapsedBlocksRef.current.has(bk)) {
        setOpenBlocks(new Set([bk]))
      }
    }
  }, [selectedVolKey, selectedBlockIndex, selectedChapter])

  const toggleVol = (volKey) => {
    setOpenVols((prev) => {
      if (prev.has(volKey)) {
        collapsedVolsRef.current.add(volKey)
        const next = new Set(prev)
        next.delete(volKey)
        return next
      }
      for (const k of prev) collapsedVolsRef.current.add(k)
      collapsedVolsRef.current.delete(volKey)
      return new Set([volKey])
    })
    pruneBlocksForVol(volKey)
  }

  const toggleBlock = (volKey, blockIndex) => {
    const key = `${volKey}#${blockIndex}`
    setOpenBlocks((prev) => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
        collapsedBlocksRef.current.add(key)
      } else {
        next.add(key)
        collapsedBlocksRef.current.delete(key)
      }
      return next
    })
  }

  const isVolOpen = (volKey) => openVols.has(volKey)
  const isBlockOpen = (volKey, blockIndex) => openBlocks.has(`${volKey}#${blockIndex}`)

  return (
    <div className="novel-structure-nav">
      <div className="novel-structure-nav__head">
        <span className="novel-structure-nav__title">卷宗</span>
        <span className="novel-structure-nav__head-right">
          <span className="novel-structure-nav__vol-meta">{SCOPE_LABEL[scope] || ''}</span>
          {headerActions}
        </span>
      </div>
      {!navTree.volumes.length ? (
        <p className="novel-structure-nav__empty">暂无卷结构，请先在大纲页生成</p>
      ) : (
        <div className="novel-structure-nav__tree">
          {navTree.volumes.map((vol) => {
            const open = isVolOpen(vol.volKey)
            const volActive = vol.volKey === selectedVolKey
            return (
              <div key={vol.volKey} className="novel-structure-nav__vol">
                <div className={`novel-structure-nav__vol-row${volActive ? ' is-active' : ''}`}>
                  <button
                    type="button"
                    className="novel-structure-nav__vol-btn"
                    onClick={() => {
                      toggleVol(vol.volKey)
                      onSelectVolume?.(vol.volKey)
                    }}
                    aria-expanded={open}
                  >
                    <span className="novel-structure-nav__chevron">{open ? '▾' : '▸'}</span>
                    <span className="novel-structure-nav__vol-label">{vol.label}</span>
                    {vol.rangeLabel && (
                      <span className="novel-structure-nav__vol-meta">{vol.rangeLabel}</span>
                    )}
                  </button>
                  {scope === 'plan' && canDeleteVolume?.(vol.volKey) && (
                    <button
                      type="button"
                      className="novel-structure-nav__node-delete"
                      title={`删除卷「${vol.label}」`}
                      aria-label={`删除卷 ${vol.label}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onDeleteVolume?.(vol.volKey)
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
                {open && (
                  <div className="novel-structure-nav__vol-body">
                    {vol.empty ? (
                      <div className="novel-structure-nav__vol-empty">
                        <span>暂无已规划/已写章节</span>
                        {onGoToPlotPlan && (
                          <button
                            type="button"
                            className="agent-chat__quick-btn"
                            onClick={() => onGoToPlotPlan(vol.volKey, 0)}
                          >
                            去规划 →
                          </button>
                        )}
                      </div>
                    ) : (
                      vol.blocks.map((block) => {
                        const blockActive = volActive && block.blockIndex === selectedBlockIndex
                        const blockOpen = isBlockOpen(vol.volKey, block.blockIndex)
                        const rangeText = block.start && block.end
                          ? (block.start === block.end
                            ? `第${block.start}章`
                            : `第${block.start}-${block.end}章`)
                          : block.rangeLabel
                        return (
                          <div key={`${vol.volKey}#${block.blockIndex}`} className="novel-structure-nav__block-wrap">
                            <div className={`novel-structure-nav__block-row${blockActive ? ' is-active' : ''}${block.hasBlockPlan ? ' has-block-plan' : ''}${block.hasChapterPlans ? ' has-chapter-plans' : ''}`}>
                              <button
                                type="button"
                                className="novel-structure-nav__block-bar"
                                onClick={() => {
                                  toggleBlock(vol.volKey, block.blockIndex)
                                  onSelectBlock?.(vol.volKey, block.blockIndex)
                                }}
                                aria-expanded={blockOpen}
                                title={block.blockStory || block.label}
                              >
                                <span className="novel-structure-nav__chevron">{blockOpen ? '▾' : '▸'}</span>
                                <span className="novel-structure-nav__block-label">{block.label}</span>
                                <span className="novel-structure-nav__block-meta">{rangeText}</span>
                                {scope === 'plan' && block.hasBlockPlan && !block.hasChapterPlans && (
                                  <span className="novel-structure-nav__block-badge">块纲</span>
                                )}
                              </button>
                              {scope === 'plan' && canDeleteBlock?.(vol.volKey, block.blockIndex) && (
                                <button
                                  type="button"
                                  className="novel-structure-nav__node-delete"
                                  title={`删除块「${block.label}」`}
                                  aria-label={`删除块 ${block.label}`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    onDeleteBlock?.(vol.volKey, block.blockIndex)
                                  }}
                                >
                                  ×
                                </button>
                              )}
                            </div>
                            {blockOpen && (
                              <ul className="novel-structure-nav__chapters">
                                {block.chapters.length === 0 && (
                                  <li className="novel-structure-nav__chapter-empty">暂无章节条目</li>
                                )}
                                {block.chapters.map((ch) => {
                                  const isActive = selectedChapter === ch.chapterNum
                                  const title = getChapterTitle?.(ch.chapterNum) || ch.planLabel || ''
                                  const planStatus = ch.isWritten
                                    ? chapterPlanUiStatus(null, true)
                                    : (planStatusByChapter.get(ch.chapterNum)
                                      || chapterPlanUiStatus(null, false))
                                  const dotCls = ch.isWritten
                                    ? 'novel-structure-nav__chapter-dot novel-structure-nav__chapter-dot--written'
                                    : planStatus.hasAnyPlan
                                      ? 'novel-structure-nav__chapter-dot novel-structure-nav__chapter-dot--planned'
                                      : 'novel-structure-nav__chapter-dot novel-structure-nav__chapter-dot--missing'
                                  const deletableBody = scope === 'chapter' && canDeleteChapter?.(ch.chapterNum)
                                  const deletablePlan = scope === 'plan'
                                    && canDeleteChapterPlan?.(vol.volKey, block.blockIndex, ch.chapterNum, ch)
                                  const deletable = deletableBody || deletablePlan
                                  return (
                                    <li key={ch.chapterNum}>
                                      <button
                                        type="button"
                                        className={`novel-structure-nav__chapter-btn${isActive ? ' is-active' : ''}`}
                                        onClick={() => onSelectChapter?.(vol.volKey, block.blockIndex, ch.chapterNum)}
                                        title={title || `第${ch.chapterNum}章`}
                                      >
                                        <span className={dotCls} aria-hidden />
                                        <span className="novel-structure-nav__chapter-num">第{ch.chapterNum}章</span>
                                        <span className="novel-structure-nav__chapter-label">
                                          {title || (scope === 'plan' && !planStatus.hasAnyPlan ? '（待规划）' : '')}
                                        </span>
                                        {deletable && (
                                          <span
                                            role="button"
                                            tabIndex={0}
                                            className="novel-structure-nav__chapter-delete"
                                            title={deletablePlan
                                              ? `删除第${ch.chapterNum}章规划`
                                              : `回退并删除第${ch.chapterNum}章及之后章节`}
                                            aria-label={`删除第${ch.chapterNum}章`}
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              if (deletablePlan) {
                                                onDeleteChapterPlan?.(vol.volKey, block.blockIndex, ch.chapterNum)
                                              } else {
                                                onDeleteChapter?.(ch.chapterNum)
                                              }
                                            }}
                                            onKeyDown={(e) => {
                                              if (e.key === 'Enter' || e.key === ' ') {
                                                e.preventDefault()
                                                e.stopPropagation()
                                                if (deletablePlan) {
                                                  onDeleteChapterPlan?.(vol.volKey, block.blockIndex, ch.chapterNum)
                                                } else {
                                                  onDeleteChapter?.(ch.chapterNum)
                                                }
                                              }
                                            }}
                                          >
                                            ×
                                          </span>
                                        )}
                                      </button>
                                    </li>
                                  )
                                })}
                              </ul>
                            )}
                          </div>
                        )
                      })
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default memo(NovelStructureNav)
