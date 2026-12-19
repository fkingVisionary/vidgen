/** The film-strip mark is shared by the public showcase and both account views. */
export function StudioBrand({ name }: { name: string }) {
  return <span className="studio-brand">
    <svg width="38" height="38" viewBox="0 0 40 40" fill="currentColor" aria-hidden="true">
      <path d="M4 6h14L8 34H1l7-21H2zM22 6h7L19 34h-7zM32 8l7 12-14 10z"/>
    </svg>
    <span>{name}</span>
  </span>;
}
