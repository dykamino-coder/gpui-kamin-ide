interface WidgetHeaderProps {
  icon: string
  title: string
  /** Optional; leave out when it would only repeat the title. */
  typeBadge?: string
}

export function WidgetHeader({ icon, title, typeBadge }: WidgetHeaderProps) {
  const isFA = icon.startsWith('fa')
  return (
    <div class="widget-header">
      <span class="widget-icon">
        {isFA ? <i class={icon} /> : icon}
      </span>
      <span class="widget-title">{title}</span>
      {typeBadge ? <span class="widget-type-badge">{typeBadge}</span> : null}
    </div>
  )
}
