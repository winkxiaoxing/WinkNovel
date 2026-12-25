export function shouldShowChapterFinalizePrompt({
  hasSelection,
  needsFinalize,
  isBlankChapter,
  isReadyToGenerate,
  hasContent,
}) {
  return Boolean(
    hasSelection
    && needsFinalize
    && (isBlankChapter || isReadyToGenerate || hasContent),
  )
}
