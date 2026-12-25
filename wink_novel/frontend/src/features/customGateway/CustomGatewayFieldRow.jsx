/** 自定义接入表单项：与 API 地址栏统一的排版 */
export default function CustomGatewayFieldRow({
  id,
  label,
  required = false,
  hint = '',
  children,
}) {
  return (
    <div className="ai-config-custom-url-row">
      <label className="ai-config-custom-url-label" htmlFor={id}>
        {label}
        {required ? <span className="ai-config-plan-type-required">必选</span> : null}
      </label>
      {children}
      {hint ? <p className="ai-config-custom-url-hint">{hint}</p> : null}
    </div>
  )
}
