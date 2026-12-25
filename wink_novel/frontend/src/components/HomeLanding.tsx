import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useScroll, useTransform } from 'framer-motion'
import { getLandingVariant, LANDING_GENRE_CHIPS } from '../themes'
import {
  getFeaturedWritingTip,
  splitWritingTipTitle,
  subscribeFeaturedWritingTip,
} from '../data/writingTips'

type HomeLandingProps = {
  theme?: string
  onEnterBookshelf?: () => void
  onOpenTrace?: () => void
  onOpenAiConfig?: () => void
  onOpenPrompts?: () => void
  onOpenTips?: () => void
}

const workflowSteps = [
  { label: '问卷立项', hint: '世界观与设定' },
  { label: '大纲生成', hint: 'SSE 流式' },
  { label: '确认建书', hint: '预览后入库' },
  { label: '卷纲 / 块纲', hint: '剧情段落' },
  { label: '章节写作', hint: '续写与修订' },
  { label: '状态更新', hint: '账本与记忆' },
]

type CardPreviewKind =
  | 'questionnaire'
  | 'sse_log'
  | 'confirm_sheet'
  | 'outline_doc'
  | 'volume_blocks'
  | 'timeline_rail'
  | 'chapter_editor'
  | 'job_queue'
  | 'agent_log'
  | 'entity_chips'
  | 'state_ledger'
  | 'world_snapshot'
  | 'api_sliders'
  | 'prompt_files'
  | 'trace_payload'

type SectionCardDef = { text: string; preview: CardPreviewKind }

const sections: Array<{
  id: string
  title: string
  subtitle: string
  desc: string
  glow: string
  cards: SectionCardDef[]
}> = [
  {
    id: 'onboarding',
    title: '问卷立项 → 大纲入库',
    subtitle: '与当前「新建小说」流程一致',
    desc: '通过结构化问卷收集设定，后端以流式方式生成大纲；在预览页确认书名与结构后一键创建作品，进入书架继续迭代。',
    glow: 'from-cyan-400/30 via-blue-500/20 to-violet-500/30',
    cards: [
      { text: '问卷驱动，减少遗漏字段', preview: 'questionnaire' },
      { text: '生成过程实时日志可见', preview: 'sse_log' },
      { text: '大纲预览后再确认落库', preview: 'confirm_sheet' },
    ],
  },
  {
    id: 'planning',
    title: '大纲 · 卷纲 · 块级剧情',
    subtitle: '作品内的「大纲」「卷纲」页',
    desc: '在单书视图中维护全书大纲、按卷拆解剧情块（块故事 / 对应章节范围），并与状态追踪时间线对照，方便检查段落是否落地。',
    glow: 'from-violet-400/30 via-indigo-500/20 to-blue-500/30',
    cards: [
      { text: '大纲结构化浏览与编辑', preview: 'outline_doc' },
      { text: '卷剧情块与章节范围对齐', preview: 'volume_blocks' },
      { text: '块纲与状态追踪交错展示', preview: 'timeline_rail' },
    ],
  },
  {
    id: 'writing',
    title: '章节写作 · 执行日志',
    subtitle: '「章节」页 + 后台 Agent 工作流',
    desc: '按章打开正文、触发续写或批处理生成；结合逻辑审稿与 Writer 输出解析。执行日志集中展示各 Agent 步骤，便于排查一次生成中的问题。',
    glow: 'from-fuchsia-400/30 via-rose-500/20 to-orange-500/25',
    cards: [
      { text: '章节列表与正文编辑', preview: 'chapter_editor' },
      { text: '流式 / 队列生成与保存', preview: 'job_queue' },
      { text: '📟 执行日志复盘', preview: 'agent_log' },
    ],
  },
  {
    id: 'continuity',
    title: '记忆系统 · 状态追踪 · 当前状态',
    subtitle: '长篇连续性的一组工具',
    desc: '实体（角色、地点、物品等）带生命周期与重要程度；每章生成后的状态追踪账本可按卷剧情块分组查看；另有世界状态快照与作品级参数，支撑下一章承接。',
    glow: 'from-emerald-400/30 via-teal-500/20 to-cyan-500/30',
    cards: [
      { text: '🧠 记忆系统与实体卡片', preview: 'entity_chips' },
      { text: '📌 按章状态追踪账本', preview: 'state_ledger' },
      { text: '🌍 当前状态与上下文预览', preview: 'world_snapshot' },
    ],
  },
  {
    id: 'studio',
    title: 'AI 配置 · 提示词 · 请求记录',
    subtitle: '全局工作室，不绑定某一本书',
    desc: '在顶部导航即可调整模型与接口参数；维护各 Agent 提示词模板。请求记录（Trace）保留调用与响应片段，用于对比提示词或模型改动前后的差异。',
    glow: 'from-amber-400/25 via-yellow-500/15 to-slate-500/20',
    cards: [
      { text: '模型与 API 参数', preview: 'api_sliders' },
      { text: '提示词分 Agent 维护', preview: 'prompt_files' },
      { text: '全链路 Trace 检索', preview: 'trace_payload' },
    ],
  },
]

function bar(isLight: boolean, w: string) {
  const bg = isLight ? 'bg-slate-400/35' : 'bg-white/22'
  return <div className={`h-1.5 rounded-full ${bg} ${w}`} />
}

function CardPreviewMock({ kind, isLight }: { kind: CardPreviewKind; isLight: boolean }) {
  const frame = `mt-4 h-[5.25rem] overflow-hidden rounded-xl border px-2.5 py-2 ${
    isLight
      ? 'border-slate-200/90 bg-gradient-to-b from-slate-50/95 to-white/80'
      : 'border-white/10 bg-gradient-to-b from-white/[0.07] to-white/[0.02]'
  }`

  switch (kind) {
    case 'questionnaire':
      return (
        <div className={frame}>
          <div className="mb-2 flex items-center gap-2">
            {bar(isLight, 'w-[28%]')}
            <div className={`ml-auto h-3 w-7 rounded ${isLight ? 'bg-cyan-500/25' : 'bg-cyan-400/20'}`} />
          </div>
          <div className="space-y-2">
            {bar(isLight, 'w-full')}
            {bar(isLight, 'w-[92%]')}
            {bar(isLight, 'w-[70%]')}
          </div>
        </div>
      )
    case 'sse_log':
      return (
        <div className={`${frame} font-mono text-[9px] leading-snug`}>
          <div className={`mb-1.5 ${isLight ? 'text-emerald-700/80' : 'text-emerald-300/85'}`}>⏳ outline · stream…</div>
          <div className={`space-y-1 ${isLight ? 'text-slate-500' : 'text-white/45'}`}>
            <div>chunk +124 · 卷结构…</div>
            <div>chunk +89 · 主角弧…</div>
            <div className={isLight ? 'text-cyan-700/70' : 'text-cyan-200/70'}>✓ outline_ready</div>
          </div>
        </div>
      )
    case 'confirm_sheet':
      return (
        <div className={frame}>
          <div className="mb-2 flex gap-2">
            <div className={`h-10 w-14 shrink-0 rounded-md ${isLight ? 'bg-slate-200/80' : 'bg-white/12'}`} />
            <div className="min-w-0 flex-1 space-y-1.5 pt-0.5">
              {bar(isLight, 'w-[55%]')}
              {bar(isLight, 'w-full')}
            </div>
          </div>
          <div className="flex justify-end gap-1.5">
            <div className={`h-4 w-12 rounded ${isLight ? 'bg-slate-200/90' : 'bg-white/14'}`} />
            <div className={`h-4 w-14 rounded ${isLight ? 'bg-cyan-600/30' : 'bg-cyan-400/25'}`} />
          </div>
        </div>
      )
    case 'outline_doc':
      return (
        <div className={frame}>
          <div className="mb-2 flex gap-1.5 border-b border-dashed pb-1.5" style={{ borderColor: isLight ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.1)' }}>
            {bar(isLight, 'w-[40%]')}
          </div>
          <div className="space-y-1.5">
            {bar(isLight, 'w-full')}
            {bar(isLight, 'w-[88%]')}
            {bar(isLight, 'w-[76%]')}
            {bar(isLight, 'w-[94%]')}
          </div>
        </div>
      )
    case 'volume_blocks':
      return (
        <div className={`${frame} flex flex-col justify-center gap-2`}>
          <div className="flex flex-wrap gap-1">
            {['1-10', '11-24', '25-40'].map((t) => (
              <span
                key={t}
                className={`rounded px-1.5 py-0.5 text-[9px] font-medium ${
                  isLight ? 'bg-violet-100 text-violet-800' : 'bg-violet-500/20 text-violet-100'
                }`}
              >
                第{t}章
              </span>
            ))}
          </div>
          {bar(isLight, 'w-full')}
          {bar(isLight, 'w-[82%]')}
        </div>
      )
    case 'timeline_rail':
      return (
        <div className={`${frame} flex items-stretch gap-2`}>
          <div className="flex w-5 flex-col items-center pt-1">
            <div className={`h-2 w-2 rounded-full ${isLight ? 'bg-indigo-500' : 'bg-indigo-300'}`} />
            <div className={`my-0.5 w-px flex-1 min-h-[12px] ${isLight ? 'bg-indigo-200' : 'bg-white/20'}`} />
            <div className={`h-2 w-2 rounded-full ${isLight ? 'bg-emerald-500' : 'bg-emerald-300'}`} />
          </div>
          <div className="min-w-0 flex-1 space-y-1.5 py-0.5">
            {bar(isLight, 'w-full')}
            {bar(isLight, 'w-[72%]')}
            <div className={`text-[9px] ${isLight ? 'text-slate-500' : 'text-white/40'}`}>状态追踪 · 交错</div>
          </div>
        </div>
      )
    case 'chapter_editor':
      return (
        <div className={frame}>
          <div className="mb-2 flex gap-1">
            <div className={`h-5 w-8 rounded text-center text-[8px] leading-5 ${isLight ? 'bg-slate-200' : 'bg-white/15'}`}>12</div>
            <div className={`h-5 w-8 rounded text-center text-[8px] leading-5 ${isLight ? 'bg-cyan-100 text-cyan-900' : 'bg-cyan-500/25 text-cyan-100'}`}>13</div>
          </div>
          <div className="space-y-1">
            {bar(isLight, 'w-full')}
            {bar(isLight, 'w-[95%]')}
            {bar(isLight, 'w-[68%]')}
          </div>
        </div>
      )
    case 'job_queue':
      return (
        <div className={`${frame} flex items-center gap-2`}>
          <div className="flex-1 space-y-1.5">
            {bar(isLight, 'w-full')}
            {bar(isLight, 'w-[85%]')}
          </div>
          <div className="flex shrink-0 flex-col gap-1">
            <div className={`h-2 w-2 rounded-full ${isLight ? 'bg-amber-400' : 'bg-amber-300'}`} />
            <div className={`h-2 w-2 rounded-full ${isLight ? 'bg-slate-300' : 'bg-white/20'}`} />
            <div className={`h-2 w-2 rounded-full ${isLight ? 'bg-slate-300' : 'bg-white/20'}`} />
          </div>
        </div>
      )
    case 'agent_log':
      return (
        <div className={`${frame} space-y-1 font-mono text-[9px]`}>
          <div className={isLight ? 'text-rose-700/75' : 'text-rose-300/80'}>[Writer] streaming…</div>
          <div className={isLight ? 'text-slate-600' : 'text-white/50'}>[LogicCheck] ok</div>
          <div className={isLight ? 'text-slate-500' : 'text-white/40'}>[StateUpdate] saved</div>
        </div>
      )
    case 'entity_chips':
      return (
        <div className={`${frame} flex flex-wrap content-start gap-1`}>
          {['角色', '地点', '物品'].map((t) => (
            <span
              key={t}
              className={`rounded-full px-2 py-0.5 text-[9px] ${isLight ? 'bg-slate-200 text-slate-700' : 'bg-white/12 text-white/75'}`}
            >
              {t}
            </span>
          ))}
          <div className="mt-1 w-full space-y-1">
            {bar(isLight, 'w-full')}
            {bar(isLight, 'w-[60%]')}
          </div>
        </div>
      )
    case 'state_ledger':
      return (
        <div className={`${frame} space-y-1.5`}>
          {[9, 10, 11].map((n) => (
            <div key={n} className="flex items-center gap-2 text-[9px]">
              <span className={`w-5 shrink-0 rounded px-0.5 text-center font-mono ${isLight ? 'bg-slate-200 text-slate-700' : 'bg-white/12 text-white/70'}`}>{n}</span>
              {bar(isLight, 'flex-1 min-w-0')}
            </div>
          ))}
        </div>
      )
    case 'world_snapshot':
      return (
        <div className={frame}>
          <div className="grid grid-cols-2 gap-1.5">
            <div className={`rounded-md p-1.5 ${isLight ? 'bg-sky-50' : 'bg-sky-500/10'}`}>
              <div className={`mb-1 text-[8px] font-semibold ${isLight ? 'text-sky-800' : 'text-sky-200'}`}>地点</div>
              {bar(isLight, 'w-full')}
            </div>
            <div className={`rounded-md p-1.5 ${isLight ? 'bg-amber-50' : 'bg-amber-400/10'}`}>
              <div className={`mb-1 text-[8px] font-semibold ${isLight ? 'text-amber-900' : 'text-amber-200'}`}>走向</div>
              {bar(isLight, 'w-full')}
            </div>
          </div>
        </div>
      )
    case 'api_sliders':
      return (
        <div className={`${frame} flex flex-col justify-center gap-2`}>
          {[72, 45, 88].map((pct, i) => (
            <div key={i} className="flex items-center gap-2">
              {bar(isLight, 'w-14 shrink-0')}
              <div className={`h-1.5 flex-1 rounded-full ${isLight ? 'bg-slate-200' : 'bg-white/10'}`}>
                <div
                  className={`h-full rounded-full ${isLight ? 'bg-amber-500/70' : 'bg-amber-300/50'}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )
    case 'prompt_files':
      return (
        <div className={`${frame} space-y-1`}>
          {['writer', 'state_update', 'logic'].map((name, i) => (
            <div
              key={name}
              className={`flex items-center gap-2 rounded-md px-1.5 py-1 text-[9px] font-mono ${
                i === 0
                  ? isLight
                    ? 'bg-amber-50 text-amber-900'
                    : 'bg-amber-400/15 text-amber-100'
                  : isLight
                    ? 'bg-slate-100/90 text-slate-600'
                    : 'bg-white/[0.06] text-white/50'
              }`}
            >
              <span className="opacity-60">{'{}'}</span>
              {name}.md
            </div>
          ))}
        </div>
      )
    case 'trace_payload':
      return (
        <div className={`${frame} font-mono text-[8px] leading-tight`}>
          <div className={isLight ? 'text-slate-500' : 'text-white/40'}>{'{'}</div>
          <div className={`pl-2 ${isLight ? 'text-slate-600' : 'text-white/55'}`}>&quot;agent&quot;: &quot;…&quot;,</div>
          <div className={`pl-2 ${isLight ? 'text-slate-600' : 'text-white/55'}`}>&quot;tokens&quot;: 4.2k</div>
          <div className={isLight ? 'text-slate-500' : 'text-white/40'}>{'}'}</div>
        </div>
      )
    default:
      return null
  }
}

function ScrollExploreHint({
  isLight,
  visible,
  onExplore,
}: {
  isLight: boolean
  visible: boolean
  onExplore: () => void
}) {
  return (
    <AnimatePresence>
      {visible && (
        <motion.button
          type="button"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 10 }}
          transition={{ delay: 0.9, duration: 0.55 }}
          onClick={onExplore}
          aria-label="向下探索更多功能"
          className="landing-scroll-hint-btn absolute bottom-5 left-1/2 z-20 flex -translate-x-1/2 flex-col items-center gap-1.5 rounded-full px-4 py-2 transition-colors hover:text-[color:var(--accent)]"
        >
          <span className="text-xs tracking-[0.12em]">向下探索</span>
          <motion.span
            aria-hidden
            animate={{ y: [0, 5, 0] }}
            transition={{ repeat: Infinity, duration: 1.5, ease: 'easeInOut' }}
            className="landing-scroll-hint-btn flex h-7 w-7 items-center justify-center rounded-full border text-sm"
          >
            ↓
          </motion.span>
        </motion.button>
      )}
    </AnimatePresence>
  )
}

function SectionCard({ card, isLight }: { card: SectionCardDef; isLight: boolean }) {
  return (
    <motion.div
      whileHover={{ scale: 1.03, y: -4 }}
      transition={{ type: 'spring', stiffness: 260, damping: 22 }}
      className="landing-feature-card group rounded-2xl p-5"
    >
      <div className="landing-feature-card-line h-px w-10 mb-4" />
      <p className="landing-feature-card-text text-sm tracking-wide">{card.text}</p>
      <CardPreviewMock kind={card.preview} isLight={isLight} />
    </motion.div>
  )
}

export default function HomeLanding({
  theme = 'dark',
  onEnterBookshelf,
  onOpenTrace,
  onOpenAiConfig,
  onOpenPrompts,
  onOpenTips,
}: HomeLandingProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({})
  const workflowRef = useRef<HTMLElement | null>(null)
  const [showScrollHint, setShowScrollHint] = useState(true)

  const scrollToWorkflow = useCallback(() => {
    workflowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [])

  useEffect(() => {
    const onScroll = () => {
      if (window.scrollY > 64) setShowScrollHint(false)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ['start start', 'end end'],
  })

  const heroY = useTransform(scrollYProgress, [0, 0.2], [0, -120])
  const heroOpacity = useTransform(scrollYProgress, [0, 0.22], [1, 0.35])
  const orbY = useTransform(scrollYProgress, [0, 1], [0, -220])
  const v = getLandingVariant(theme)
  const { themeId, guofeng, isLight, heroImage, kicker, fadeBottom } = v
  const [featuredTip, setFeaturedTip] = useState(() => getFeaturedWritingTip())
  useEffect(() => {
    return subscribeFeaturedWritingTip(() => setFeaturedTip(getFeaturedWritingTip()))
  }, [])
  const [titleLine1, titleLine2] = splitWritingTipTitle(featuredTip)
  const subtitle = featuredTip?.homeIntro || featuredTip?.summary || ''
  const heroCentered = !guofeng
  const landingClass = `home-landing home-landing--${themeId} ${guofeng ? 'home-landing--guofeng' : 'home-landing--basic'}`

  return (
    <div
      ref={containerRef}
      className={landingClass}
    >
      <section className="relative min-h-[88svh] overflow-hidden">
        {guofeng && heroImage ? (
          <>
            <div
              className="absolute inset-0 bg-cover bg-right-bottom bg-no-repeat"
              style={{ backgroundImage: `url(${heroImage})` }}
              aria-hidden
            />
            <div
              className={`absolute inset-0 ${!isLight ? 'landing-hero-overlay-dark' : ''}`}
              aria-hidden
              // style={
              //   isLight
              //     ? {
              //         background:
              //           'linear-gradient(90deg, color-mix(in srgb, var(--bg-base) 94%, transparent) 0%, color-mix(in srgb, var(--bg-base) 82%, transparent) 40%, color-mix(in srgb, var(--bg-base) 35%, transparent) 70%, transparent 100%)',
              //       }
              //     : undefined
              // }
            />
          </>
        ) : (
          <>
            <motion.div style={{ y: orbY }} className="absolute inset-0">
              <div className="landing-hero-orb-a absolute -top-32 -left-28 h-[36rem] w-[36rem] rounded-full blur-[120px]" />
              <div className="landing-hero-orb-b absolute top-24 -right-28 h-[32rem] w-[32rem] rounded-full blur-[120px]" />
              <div className="landing-hero-orb-c absolute bottom-[-8rem] left-1/3 h-[28rem] w-[28rem] rounded-full blur-[120px]" />
            </motion.div>
            <div className="landing-hero-bg-mesh absolute inset-0" aria-hidden />
          </>
        )}

        <motion.div
          style={{ y: heroY, opacity: heroOpacity }}
          className={`relative z-10 mx-auto flex min-h-[88svh] max-w-7xl flex-col justify-center px-6 pb-16 lg:px-10 ${
            heroCentered ? 'items-center text-center' : 'items-start text-left'
          }`}
        >
          <div className={heroCentered ? 'max-w-5xl' : 'max-w-3xl'}>
          <motion.span
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, ease: 'easeOut' }}
            className={`mb-6 inline-block rounded-full px-4 py-1.5 text-xs tracking-[0.18em] backdrop-blur ${
              guofeng
                ? 'landing-kicker'
                : isLight
                  ? 'border border-slate-300/70 bg-white/65 text-slate-600 uppercase'
                  : 'border border-white/20 bg-white/10 text-white/80 uppercase'
            }`}
          >
            {kicker}
          </motion.span>

          <motion.h1
            initial={{ opacity: 0, y: 22 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.15, duration: 0.9, ease: 'easeOut' }}
            className="landing-hero-title max-w-4xl text-4xl font-semibold leading-[1.08] sm:text-5xl lg:text-6xl"
          >
            {titleLine1}
            <span className="landing-hero-line2">{titleLine2}</span>
          </motion.h1>

          <motion.p
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.35, duration: 0.8 }}
            className={`mt-7 max-w-3xl text-base sm:text-lg leading-relaxed ${
              guofeng ? 'landing-muted' : isLight ? 'text-slate-600' : 'text-white/70'
            }`}
          >
            {subtitle}
          </motion.p>

          {/* <motion.ul
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.42, duration: 0.7 }}
            className="landing-tip-title-grid"
            aria-label="本期干货要点"
          >
            {(featuredTip?.points || []).map((point, index) => (
              <li key={point.title}>
                <span>{String(index + 1).padStart(2, '0')}</span>
                <strong>{point.title}</strong>
              </li>
            ))}
          </motion.ul> */}

          {guofeng && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.4, duration: 0.7 }}
              className="mt-5 flex flex-wrap gap-2"
            >
              {LANDING_GENRE_CHIPS.map((g) => (
                <span key={g} className="landing-genre rounded-md px-3 py-1 text-xs tracking-[0.06em]" style={{ display: 'none' }}>
                  {g}
                </span>
              ))}
            </motion.div>
          )}

          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.5, duration: 0.8 }}
            className={`mt-7 flex flex-wrap gap-4 ${heroCentered ? 'justify-center' : ''}`}
          >
            <button
              type="button"
              onClick={onOpenTips}
              className={
                guofeng
                  ? 'landing-btn-primary rounded-md px-6 py-3 text-sm font-medium tracking-[0.05em] transition-all hover:scale-[1.02]'
                  : 'landing-btn-cta rounded-xl px-6 py-3 text-sm font-medium transition-all hover:scale-[1.04]'
              }
            >
              查看具体方法
            </button>
            <button
              type="button"
              onClick={onEnterBookshelf}
              className={
                guofeng
                  ? 'landing-btn-secondary rounded-md px-6 py-3 text-sm font-medium tracking-[0.05em] transition-all hover:scale-[1.02]'
                  : 'landing-btn-ghost-cta rounded-xl px-6 py-3 text-sm font-medium backdrop-blur-xl transition-all hover:scale-[1.04]'
              }
            >
              进入书架
            </button>
          </motion.div>

          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.62, duration: 0.6 }}
            className={`mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm ${
              heroCentered ? 'justify-center' : ''
            } ${guofeng ? 'landing-muted' : isLight ? 'text-slate-500' : 'text-white/50'}`}
          >
            <span className={guofeng ? '' : isLight ? 'text-slate-400' : 'text-white/40'}>全局</span>
            {onOpenAiConfig && (
              <button type="button" onClick={onOpenAiConfig} className="underline-offset-4 hover:underline">
                AI 配置
              </button>
            )}
            {onOpenPrompts && (
              <button type="button" onClick={onOpenPrompts} className="underline-offset-4 hover:underline">
                提示词
              </button>
            )}
            {onOpenTrace && (
              <button type="button" onClick={onOpenTrace} className="underline-offset-4 hover:underline">
                请求记录
              </button>
            )}
          </motion.div>
          </div>
        </motion.div>

        <motion.div
          aria-hidden
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.75, duration: 0.8 }}
          className={`pointer-events-none absolute inset-x-0 bottom-0 z-[15] h-28 bg-gradient-to-t ${
            guofeng ? '' : isLight ? 'from-[#f4f7ff] via-[#f4f7ff]/55 to-transparent' : 'from-[#04050a] via-[#04050a]/55 to-transparent'
          }`}
          style={
            guofeng
              ? { backgroundImage: `linear-gradient(to top, ${fadeBottom}, color-mix(in srgb, ${fadeBottom} 55%, transparent), transparent)` }
              : undefined
          }
        />
        <ScrollExploreHint isLight={isLight} visible={showScrollHint} onExplore={scrollToWorkflow} />
      </section>

      <section
        ref={workflowRef}
        id="workflow"
        className="landing-section-paper relative scroll-mt-24 border-t py-14 sm:py-16"
      >
        <div className="mx-auto max-w-7xl px-6">
          <p className="landing-section-muted mb-6 text-center text-xs uppercase tracking-[0.22em]">
            典型创作工作流
          </p>
          <div className="flex flex-wrap items-stretch justify-center gap-y-3 sm:gap-y-4">
            {workflowSteps.map((step, i) => (
              <div key={step.label} className="flex items-center">
                <div className="landing-workflow-step min-w-[7.5rem] rounded-xl px-3 py-2.5 text-center sm:min-w-[8.5rem]">
                  <div className="landing-workflow-step-title text-xs font-semibold sm:text-sm">{step.label}</div>
                  <div className="landing-workflow-step-hint mt-0.5 text-[10px] sm:text-[11px]">{step.hint}</div>
                </div>
                {i < workflowSteps.length - 1 && (
                  <span
                    className="landing-workflow-arrow mx-1.5 hidden shrink-0 select-none text-lg sm:mx-2 sm:inline"
                    aria-hidden
                  >
                    →
                  </span>
                )}
              </div>
            ))}
          </div>
          <p className="landing-section-muted mx-auto mt-8 max-w-2xl text-center text-sm leading-relaxed">
            打开书架中的任意作品后，可使用顶部标签切换：章节、大纲、卷纲、状态追踪、当前状态、记忆系统、参数与执行日志等。
          </p>
        </div>
      </section>

      {sections.map((section, idx) => (
        <section
          key={section.id}
          id={section.id}
          ref={(el) => {
            sectionRefs.current[section.id] = el
          }}
          className="landing-feature-section relative min-h-screen scroll-mt-24 overflow-hidden"
        >
          <motion.div
            initial={{ opacity: 0, y: 40 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.35 }}
            transition={{ duration: 0.8, ease: 'easeOut' }}
            className="relative z-10 mx-auto flex min-h-screen max-w-7xl flex-col justify-center px-6 py-20"
          >
            <div className="grid items-center gap-12 lg:grid-cols-[1.15fr_1fr]">
              <div>
                <p className="landing-feature-kicker mb-4 text-xs uppercase tracking-[0.2em]">
                  功能模块 {String(idx + 1).padStart(2, '0')}
                </p>
                <h2 className="landing-feature-title text-4xl font-semibold leading-[1.05] tracking-tight sm:text-5xl lg:text-6xl">
                  {section.title}
                </h2>
                <p className="landing-feature-subtitle mt-5 text-xl">{section.subtitle}</p>
                <p className="landing-feature-desc mt-5 max-w-xl text-base leading-relaxed">{section.desc}</p>
              </div>

              <div className="grid gap-4">
                {section.cards.map((card) => (
                  <SectionCard key={card.text} card={card} isLight={isLight} />
                ))}
              </div>
            </div>
          </motion.div>
        </section>
      ))}

      <footer className="landing-section-paper landing-muted border-t py-10 text-center text-sm">
        <p className="font-medium text-current">WinkNovel</p>
        <p className="mt-1 max-w-lg mx-auto leading-relaxed">
          本地/自部署的网文 AI 工作台：大纲与卷纲规划、按章生成、实体记忆与状态账本、以及可复盘的请求记录。
        </p>
      </footer>
    </div>
  )
}
