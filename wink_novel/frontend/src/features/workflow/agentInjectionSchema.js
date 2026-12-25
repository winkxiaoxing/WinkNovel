/** 工作流节点 Agent 与小说设置中注入上下文的映射（与 NovelDetail AGENT_INJECTION_SCHEMA 对齐） */

export const AGENT_INJECTION_SCHEMA = [
  {
    agent: 'block_outline',
    icon: '🗒',
    label: '块纲 Agent',
    desc: '生成章节级剧情表，与卷纲剧情块一一对应',
    fields: [
      { key: '本块对应剧情块', label: '本块对应剧情块', desc: '卷纲产出的单条剧情块对象' },
      { key: '大纲', label: '精简大纲', required: true },
      { key: '本卷基本信息', label: '本卷基本信息' },
      { key: '最近状态追踪', label: '状态追踪', hasCount: true, countLabel: '章', defaultCount: 10 },
      { key: '活跃实体摘要', label: '活跃实体摘要' },
      { key: '未回收伏笔', label: '未回收伏笔' },
    ],
  },
  {
    agent: 'writer',
    icon: '✍️',
    label: '正文写作 Agent',
    desc: '根据块纲和实体状态生成章节正文',
    fields: [
      { key: '大纲', label: '精简大纲' },
      { key: '本章章节卡', label: '本章章节卡（剧情规划）', required: true },
      { key: '本章块内写作指引', label: '块内写作指引' },
      { key: '本卷基本信息', label: '本卷基本信息' },
      { key: '最近状态追踪', label: '状态追踪', hasCount: true, countLabel: '章', defaultCount: 10 },
      { key: '活跃实体', label: '活跃实体', required: true },
      { key: '冷却实体摘要', label: '冷却实体摘要' },
      { key: '终结实体警告', label: '终结实体警告', hasCount: true, countLabel: '条', defaultCount: 50 },
      { key: '已解锁世界秘闻', label: '已解锁秘闻' },
      { key: '完整前文', label: '前文内容', hasCount: true, countLabel: '章', defaultCount: 1, required: true },
    ],
  },
  {
    agent: 'quality_check',
    icon: '🔍',
    label: '质量检查 Agent',
    desc: '对正文做一致性和逻辑检查',
    fields: [
      { key: '最近状态追踪', label: '状态追踪', hasCount: true, countLabel: '章', defaultCount: 2 },
      { key: '活跃实体', label: '活跃实体' },
      { key: '冷却实体摘要', label: '冷却实体摘要' },
      { key: '完整前文', label: '前文内容', hasCount: true, countLabel: '章', defaultCount: 1 },
    ],
  },
  {
    agent: 'state_update',
    icon: '🔄',
    label: '状态更新 Agent',
    desc: '从定稿正文提取并维护世界状态',
    fields: [
      { key: '活跃实体', label: '活跃实体', required: true },
      { key: '冷却实体摘要', label: '冷却实体摘要' },
      { key: '最近状态追踪', label: '状态追踪', hasCount: true, countLabel: '章', defaultCount: 2 },
      { key: '上章摘要', label: '上章摘要' },
    ],
  },
  {
    agent: 'refine',
    icon: '✨',
    label: '润色 Agent',
    desc: '对上游正文进行文笔润色与去 AI 味',
    fields: [
      { key: '上游正文', label: '待润色正文', desc: '来自连线输入的正文内容', required: true },
    ],
  },
]

/** 工作流节点 type → 注入 schema agent key */
export const NODE_INJECTION_AGENT = {
  block_outline: 'block_outline',
  write: 'writer',
  logic_check: 'quality_check',
  state_update: 'state_update',
  refine: 'refine',
}

export function getInjectionSchemaForNodeType(nodeType) {
  const agentKey = NODE_INJECTION_AGENT[nodeType]
  if (!agentKey) return null
  return AGENT_INJECTION_SCHEMA.find((s) => s.agent === agentKey) || null
}
