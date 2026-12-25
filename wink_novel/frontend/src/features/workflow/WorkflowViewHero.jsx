import { IconAssets, IconTemplates, IconWorkflows } from './WorkflowIcons'

const HERO_META = {
  my: {
    kicker: '创作库',
    Icon: IconWorkflows,
    description:
      '管理你已下载、自建或可编辑的完整工作流。在此查看最近打开与收藏，一键进入创作中心继续编排、保存与试运行。',
  },
  assets: {
    kicker: '统一组件库',
    Icon: IconAssets,
    description:
      '与创作中心组件库同步：Agent 预设、流程片段在此管理。画布固定开始/结束锚点；中间节点请使用 Agent 预设或模板，不再提供裸「流程节点」。',
  },
  templates: {
    kicker: '模板发现',
    Icon: IconTemplates,
    description:
      '10 条官方工作流：6 条基础连载 + 4 条创意增强（分镜 / 角色 / 爽点 / 悬念）。若列表偏少，可能是之前隐藏过官方模板，可点「恢复全部」。',
  },
}

export default function WorkflowViewHero({
  variant = 'my',
  title,
  meta,
  actions = null,
}) {
  const cfg = HERO_META[variant] || HERO_META.my
  const Icon = cfg.Icon

  return (
    <header className={`wf-view-hero wf-view-hero--${variant}`}>
      <div className="wf-view-hero-glow" aria-hidden />
      <div className="wf-view-hero-inner">
        <div className="wf-view-hero-main">
          <div className="wf-view-hero-icon" aria-hidden>
            <Icon size={22} />
          </div>
          <div className="wf-view-hero-copy">
            <span className="wf-view-hero-kicker">{cfg.kicker}</span>
            <h2 className="wf-view-hero-title">{title}</h2>
            <p className="wf-view-hero-desc">{cfg.description}</p>
            {meta && <p className="wf-view-hero-meta">{meta}</p>}
          </div>
        </div>
        {actions && (
          <div className="wf-view-hero-actions">
            {actions}
          </div>
        )}
      </div>
    </header>
  )
}
