import { ViewportPortal } from '@xyflow/react'

export default function WorkflowSnapGuides({ guides = [] }) {
  if (!guides.length) return null

  return (
    <ViewportPortal>
      <svg className="wf-snap-guides-flow" aria-hidden="true">
        {guides.map((g, i) => (
          g.orientation === 'v' ? (
            <line
              key={`v-${i}`}
              x1={g.pos}
              y1={g.y1}
              x2={g.pos}
              y2={g.y2}
              className="wf-snap-guide-line is-v"
            />
          ) : (
            <line
              key={`h-${i}`}
              x1={g.x1}
              y1={g.pos}
              x2={g.x2}
              y2={g.pos}
              className="wf-snap-guide-line is-h"
            />
          )
        ))}
      </svg>
    </ViewportPortal>
  )
}
