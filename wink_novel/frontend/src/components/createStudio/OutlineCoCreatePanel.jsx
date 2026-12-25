import OutlineDraftWorkbench from '../OutlineDraftWorkbench'
import { STUDIO_COCREATE_DRAFT_STORAGE_KEY } from './studioDraftUtils'

export default function OutlineCoCreatePanel({
  onSuccess,
  onProgressChange,
  coCreateDraftId = '',
  onCoCreateDraftIdChange,
}) {
  return (
    <div className="cocreate-studio">
      <OutlineDraftWorkbench
        embedded
        lockedMode="brainstorm"
        initialMode="brainstorm"
        leadVariant="chat"
        onProgressChange={onProgressChange}
        onSuccess={onSuccess}
        initialDraftId={coCreateDraftId}
        sharedDraftStorageKey={STUDIO_COCREATE_DRAFT_STORAGE_KEY}
        onDraftIdChange={onCoCreateDraftIdChange}
      />
    </div>
  )
}
