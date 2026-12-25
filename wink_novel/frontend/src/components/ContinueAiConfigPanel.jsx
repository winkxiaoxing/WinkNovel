import BookAgentConfigPanel from './BookAgentConfigPanel'

export default function ContinueAiConfigPanel({
  projectName,
}) {
  return (
    <div className="continue-workspace-agent-config">
      <BookAgentConfigPanel
        novelName={projectName}
        title="AI 配置"
        description="续写准备、创作阶段与普通书籍一样，统一使用顶部「AI 配置」中的全局 Agent。"
      />
    </div>
  )
}
