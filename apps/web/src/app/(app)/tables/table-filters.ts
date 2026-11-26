export type TableFilter = 'ALL' | 'FREE' | 'OCCUPIED' | 'RESERVED' | 'PAYMENT_PENDING' | 'UNAVAILABLE';

type FilterableTable = {
  label: string;
  area: string | null;
  group?: { name: string } | null;
  groups?: Array<{ name: string }>;
  status: string;
  isActive: boolean;
};

export function matchesTableFilters(table: FilterableTable, search: string, status: TableFilter) {
  const unavailable = !table.isActive || table.status === 'OUT_OF_SERVICE';
  if (status === 'UNAVAILABLE' ? !unavailable : status !== 'ALL' && (unavailable || table.status !== status)) {
    return false;
  }
  const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es');
  return normalize([table.label, table.area, table.group?.name, ...(table.groups ?? []).map((group) => group.name)].filter(Boolean).join(' '))
    .includes(normalize(search.trim()));
}
