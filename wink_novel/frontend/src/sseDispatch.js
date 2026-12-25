/**
 * 串行分发 SSE 事件。消费者可以返回 Promise；调用方必须等其完成后，
 * 才能继续处理后续事件或宣告流结束。
 */
export async function dispatchSSEEvent(onMessage, event) {
  if (typeof onMessage === 'function') await onMessage(event)
}
