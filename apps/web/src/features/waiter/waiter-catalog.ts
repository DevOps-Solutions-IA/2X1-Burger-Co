type CategorizedProduct = { name: string; code: string; isActive: boolean; category: { name: string; slug?: string } };

function categoryLabel(product: CategorizedProduct) {
  const name = product.category.name.trim() || 'Sin categoria';
  const key = (product.category.slug || name).trim().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es');
  const aliases: Record<string, string> = {
    hamburguesas: 'Combos', combos: 'Combos', aguas: 'Bebidas', bebidas: 'Bebidas',
    adiciones: 'Adiciones', empaques: 'Empaques', insumos: 'Insumos',
  };
  return aliases[key] ?? name;
}

export function waiterCatalogCategories(products: readonly CategorizedProduct[]) {
  const categories = [...new Set(products.filter(product => product.isActive).map(categoryLabel))];
  const preferred = ['Combos', 'Bebidas', 'Adiciones', 'Empaques', 'Insumos'];
  categories.sort((left, right) => {
    const rank = (name: string) => preferred.includes(name) ? preferred.indexOf(name) : preferred.length;
    return rank(left) - rank(right) || left.localeCompare(right, 'es');
  });
  return ['Todos', ...categories];
}

export function filterWaiterCatalog<T extends CategorizedProduct>(products: readonly T[], category: string, search = ''): T[] {
  const active = products.filter(product => product.isActive);
  const normalize = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es').trim();
  const term = normalize(search);
  const allCategories = category === 'Todos' || !waiterCatalogCategories(active).includes(category);
  return active.filter(product => (allCategories || categoryLabel(product) === category) &&
    (!term || normalize(product.name).includes(term) || normalize(product.code).includes(term)));
}
