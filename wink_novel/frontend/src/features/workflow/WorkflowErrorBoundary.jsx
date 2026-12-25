import { Component } from 'react'

export default class WorkflowErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    try {
      console.error('[WorkflowErrorBoundary]', error, info)
    } catch {
      // ignore
    }
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="wf-error-boundary" role="alert">
        <strong>工作流界面遇到异常</strong>
        <span>当前本地草稿会自动保留。可以重新打开工作台继续编辑。</span>
        <button type="button" className="wf-btn-primary" onClick={() => this.setState({ error: null })}>
          重新打开工作台
        </button>
      </div>
    )
  }
}
