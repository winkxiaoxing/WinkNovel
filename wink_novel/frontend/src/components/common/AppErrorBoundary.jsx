import { Component, Fragment } from 'react'

export default class AppErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null, retryKey: 0 }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('[AppErrorBoundary]', error, info)
  }

  retry = () => {
    this.setState((state) => ({ error: null, retryKey: state.retryKey + 1 }))
  }

  render() {
    if (!this.state.error) {
      return <Fragment key={this.state.retryKey}>{this.props.children}</Fragment>
    }
    return (
      <div className="app-fatal-error" role="alert">
        <strong>当前界面暂时无法显示</strong>
        <p>未提交到服务器的内容可能仍保留在本机缓存中。可以先重新打开当前界面。</p>
        <div className="app-fatal-error__actions">
          <button type="button" className="btn-primary" onClick={this.retry}>重新打开当前界面</button>
          <button type="button" className="btn-ghost" onClick={() => window.location.reload()}>刷新应用</button>
        </div>
      </div>
    )
  }
}
