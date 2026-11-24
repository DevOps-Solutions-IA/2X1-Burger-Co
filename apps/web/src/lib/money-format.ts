// Keep the existing COP presentation while preserving stored monetary cents.
export function formatMoney(value: number | string) {
  return `COP\u00a0${new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 }).format(Number(value))}`;
}
