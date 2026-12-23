import { Children, useMemo } from 'react'
import { DarkDropdown } from './DarkDropdown.jsx'

function optionsFromChildren(children) {
  return Children.toArray(children)
    .filter((child) => child != null && typeof child === 'object' && child.props != null)
    .map((child) => ({
      value: child.props.value ?? '',
      label: Children.toArray(child.props.children).join(''),
      disabled: !!child.props.disabled,
    }))
}

export function Select({
  label,
  error,
  children,
  className = '',
  value,
  onChange,
  disabled,
  id,
  placement,
  menuClassName,
  minMenuWidth,
  triggerClassName = '',
  ...rest
}) {
  const options = useMemo(() => optionsFromChildren(children), [children])
  const placeholder = options.find((o) => o.value === '')?.label || 'Selecionar…'

  return (
    <div className={`block ${className || 'w-full'}`}>
      {label && (
        <span id={id ? `${id}-label` : undefined} className="mb-1.5 block text-sm font-semibold text-ink">
          {label}
        </span>
      )}
      <DarkDropdown
        value={value}
        onChange={onChange}
        options={options}
        placeholder={placeholder}
        disabled={disabled}
        placement={placement ?? 'auto'}
        menuClassName={menuClassName}
        minMenuWidth={minMenuWidth}
        ariaLabel={label || rest['aria-label']}
        triggerClassName={`${error ? 'border-err' : ''} ${triggerClassName}`.trim()}
      />
      {error && <p className="mt-1 text-xs text-err">{error}</p>}
    </div>
  )
}
