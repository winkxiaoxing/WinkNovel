export default function ReadinessFlowchart({
  readiness,
  onStepClick,
  onStartContinue,
  loading = false,
}) {
  const steps = readiness?.steps || []
  const canContinue = !!readiness?.can_continue
  const doneCount = steps.filter((s) => s.done).length
  const pct = steps.length ? Math.round((doneCount / steps.length) * 100) : 0

  return (
    <aside className="continue-readiness-panel refine-nav-panel" aria-label="准备就绪流程">
      <div className="continue-readiness-head">
        <div>
          <h3 className="continue-readiness-title">准备就绪</h3>
          <p className="continue-readiness-sub">完成全部步骤后可开始续写</p>
        </div>
        <div className="continue-readiness-ring" aria-hidden style={{ '--pct': pct }}>
          <span className="continue-readiness-ring-text">{doneCount}/{steps.length}</span>
        </div>
      </div>

      <ol className="continue-readiness-stepper">
        {steps.map((step, idx) => {
          const prevDone = idx === 0 || steps[idx - 1]?.done
          const locked = !prevDone && !step.done
          const clickable = step.tab && !locked
          const isLast = idx === steps.length - 1
          const status = step.done ? 'done' : locked ? 'locked' : 'pending'

          return (
            <li
              key={step.key}
              className={[
                'continue-readiness-stepper-item',
                `is-${status}`,
                clickable ? 'is-clickable' : '',
              ].filter(Boolean).join(' ')}
            >
              <div className="continue-readiness-stepper-rail" aria-hidden>
                <span className={`continue-readiness-node is-${status}`}>
                  {step.done ? '✓' : idx + 1}
                </span>
                {!isLast && <span className={`continue-readiness-connector is-${step.done ? 'done' : 'idle'}`} />}
              </div>
              <button
                type="button"
                className="continue-readiness-stepper-body"
                disabled={!clickable}
                onClick={() => clickable && onStepClick?.(step.tab)}
                title={step.detail || step.label}
              >
                <span className="continue-readiness-step-label">{step.label}</span>
                {step.detail && (
                  <span className="continue-readiness-step-detail">{step.detail}</span>
                )}
              </button>
            </li>
          )
        })}
      </ol>

      <button
        type="button"
        className="btn-primary continue-readiness-start"
        disabled={!canContinue || loading}
        onClick={onStartContinue}
        title={canContinue ? '进入创作界面，从下一章开始续写' : '请先完成上方全部准备步骤'}
      >
        {canContinue ? '开始续写正文' : '🔒 尚未就绪'}
      </button>
      {readiness?.next_chapter > 0 && (
        <p className="continue-readiness-next">
          续写起点：第 {readiness.next_chapter} 章
        </p>
      )}
    </aside>
  )
}
