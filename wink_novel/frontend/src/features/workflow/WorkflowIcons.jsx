/** 工作流模块内联 SVG 图标（统一描边风格） */

function IconBase({ children, size = 18, className = '' }) {
  return (
    <svg
      className={`wf-icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  )
}

export function IconWorkflows(props) {
  return (
    <IconBase {...props}>
      <path d="M4 6h16M4 12h10M4 18h14" />
      <circle cx="19" cy="12" r="2" fill="currentColor" stroke="none" />
    </IconBase>
  )
}

export function IconWorkbench(props) {
  return (
    <IconBase {...props}>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <path d="M14 17h7M14 14h4" />
    </IconBase>
  )
}

export function IconAssets(props) {
  return (
    <IconBase {...props}>
      <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" />
      <path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" />
    </IconBase>
  )
}

export function IconTemplates(props) {
  return (
    <IconBase {...props}>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M8 8h8M8 12h8M8 16h5" />
    </IconBase>
  )
}

export function IconSearch(props) {
  return (
    <IconBase {...props}>
      <circle cx="11" cy="11" r="6" />
      <path d="M16 16l4 4" />
    </IconBase>
  )
}

export function IconSave(props) {
  return (
    <IconBase {...props}>
      <path d="M5 5h12l2 2v12a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1z" />
      <path d="M7 5v4h10V5M7 19h10" />
    </IconBase>
  )
}

export function IconCopy(props) {
  return (
    <IconBase {...props}>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M6 16H5a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v1" />
    </IconBase>
  )
}

export function IconTrash(props) {
  return (
    <IconBase {...props}>
      <path d="M4 7h16M9 7V5h6v2M10 11v5M14 11v5M6 7l1 12h10l1-12" />
    </IconBase>
  )
}

export function IconPlay(props) {
  return (
    <IconBase {...props}>
      <polygon points="8,5 19,12 8,19" fill="currentColor" stroke="none" />
    </IconBase>
  )
}

export function IconPlus(props) {
  return (
    <IconBase {...props}>
      <path d="M12 5v14M5 12h14" />
    </IconBase>
  )
}

export function IconLayers(props) {
  return (
    <IconBase {...props}>
      <path d="M12 3l9 5-9 5-9-5 9-5z" />
      <path d="M3 12l9 5 9-5M3 17l9 5 9-5" />
    </IconBase>
  )
}

export function IconVariable(props) {
  return (
    <IconBase {...props}>
      <path d="M6 6l12 12M6 18L18 6" />
      <circle cx="6" cy="6" r="2" fill="currentColor" stroke="none" />
      <circle cx="18" cy="18" r="2" fill="currentColor" stroke="none" />
    </IconBase>
  )
}

export function IconChevronLeft(props) {
  return (
    <IconBase {...props}>
      <path d="M14 6l-6 6 6 6" />
    </IconBase>
  )
}

export function IconPanelLeft(props) {
  return (
    <IconBase {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </IconBase>
  )
}

export function IconPanelRight(props) {
  return (
    <IconBase {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
    </IconBase>
  )
}

export function IconSpark(props) {
  return (
    <IconBase {...props}>
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8" />
    </IconBase>
  )
}

export function IconCheck(props) {
  return (
    <IconBase {...props}>
      <path d="M5 12l4 4 10-10" />
    </IconBase>
  )
}

export function IconDownload(props) {
  return (
    <IconBase {...props}>
      <path d="M12 4v10" />
      <path d="M8 10l4 4 4-4" />
      <path d="M5 20h14" />
    </IconBase>
  )
}

export function IconLock(props) {
  return (
    <IconBase {...props}>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 118 0v3" />
    </IconBase>
  )
}

export function IconGrid(props) {
  return (
    <IconBase {...props}>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </IconBase>
  )
}

export function IconList(props) {
  return (
    <IconBase {...props}>
      <path d="M8 6h13M8 12h13M8 18h13" />
      <circle cx="4" cy="6" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="4" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="4" cy="18" r="1.5" fill="currentColor" stroke="none" />
    </IconBase>
  )
}

export function IconTimeline(props) {
  return (
    <IconBase {...props}>
      <path d="M4 6h4v12H4zM10 10h4v8h-4zM16 4h4v14h-4z" />
    </IconBase>
  )
}

export function IconHistory(props) {
  return (
    <IconBase {...props}>
      <path d="M4 7v5h5" />
      <path d="M5.5 12A7 7 0 1020 9.5" />
      <path d="M12 7v5l3 2" />
    </IconBase>
  )
}

export function IconUndo(props) {
  return (
    <IconBase {...props}>
      <path d="M8 7H4v4" />
      <path d="M4 11c2.2-3.8 7.2-4.6 10.5-1.8" />
    </IconBase>
  )
}

export function IconRedo(props) {
  return (
    <IconBase {...props}>
      <path d="M16 7h4v4" />
      <path d="M20 11c-2.2-3.8-7.2-4.6-10.5-1.8" />
    </IconBase>
  )
}

export function IconWrite(props) {
  return (
    <IconBase {...props}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4 12.5-12.5z" />
    </IconBase>
  )
}

export function IconInput(props) {
  return (
    <IconBase {...props}>
      <path d="M4 7h16M4 12h10M4 17h14" />
      <circle cx="18" cy="12" r="2" fill="currentColor" stroke="none" />
    </IconBase>
  )
}

export function IconInspect(props) {
  return (
    <IconBase {...props}>
      <circle cx="11" cy="11" r="7" />
      <path d="M21 21l-4.3-4.3" />
      <path d="M11 8v6M8 11h6" />
    </IconBase>
  )
}

export function IconOptimize(props) {
  return (
    <IconBase {...props}>
      <path d="M12 3l2.2 6.8H21l-5.5 4 2.1 6.7L12 16.5 6.4 20.5l2.1-6.7L3 9.8h6.8L12 3z" />
    </IconBase>
  )
}

export function IconOutput(props) {
  return (
    <IconBase {...props}>
      <path d="M12 3v12" />
      <path d="M8 11l4 4 4-4" />
      <path d="M5 21h14" />
    </IconBase>
  )
}

export function IconBranch(props) {
  return (
    <IconBase {...props}>
      <path d="M6 3v12" />
      <circle cx="6" cy="18" r="2" fill="currentColor" stroke="none" />
      <circle cx="18" cy="6" r="2" fill="currentColor" stroke="none" />
      <circle cx="18" cy="18" r="2" fill="currentColor" stroke="none" />
      <path d="M6 15h8a4 4 0 014-4V6" />
    </IconBase>
  )
}

export function IconSnippet(props) {
  return (
    <IconBase {...props}>
      <rect x="3" y="5" width="8" height="8" rx="1.5" />
      <rect x="13" y="11" width="8" height="8" rx="1.5" />
      <path d="M11 9l2 2M11 15h2" />
    </IconBase>
  )
}
