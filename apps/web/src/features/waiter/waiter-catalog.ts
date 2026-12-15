type CategorizedProduct = { waiterPopularityRank?: number | null; name: string; code: string; isActive: boolean; category: { name: string; slug?: string } };

function categoryLabel(product: CategorizedProduct) {
  const name = product.category.name.trim() || 'Sin categoria';
  const key = (product.category.slug || name).trim().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es');
  const aliases: Record<string, string> = {
    hamburguesas: 'Combos', combos: 'Combos', aguas: 'Bebidas', bebidas: 'Bebidas',
    adiciones: 'Adiciones', empaques: 'Empaques', insumos: 'Insumos',
    'jugos naturales': 'Bebidas', 'jugos y bebidas': 'Bebidas',
    'aguas y aguas saborizadas': 'Bebidas', 'bebidas hidratantes y funcionales': 'Bebidas',
    'cervezas, refajos y micheladas': 'Bebidas', 'coca-cola': 'Bebidas',
    'jugos envasados y bebidas de te': 'Bebidas', 'limonadas naturales': 'Bebidas',
    'otras gaseosas y refrescos': 'Bebidas', quatro: 'Bebidas', sprite: 'Bebidas',
    'sodas saborizadas': 'Bebidas',
    'com-aguas-y-aguas-saborizadas': 'Bebidas',
    'com-bebidas-hidratantes-y-funcionales': 'Bebidas',
    'com-cervezas-refajos-y-micheladas': 'Bebidas', 'com-coca-cola': 'Bebidas',
    'com-jugos-envasados-y-bebidas-de-te': 'Bebidas',
    'com-jugos-naturales-en-agua-16-oz': 'Bebidas', 'com-jugos-naturales-en-leche-16-oz': 'Bebidas',
    'com-jugos-y-bebidas': 'Bebidas', 'com-limonadas-naturales': 'Bebidas',
    'com-otras-gaseosas-y-refrescos': 'Bebidas', 'com-postobon-1-5-l': 'Bebidas',
    'com-postobon-400-ml': 'Bebidas', 'com-quatro': 'Bebidas', 'com-sodas-saborizadas': 'Bebidas',
    'com-sprite': 'Bebidas',
    'com-aguas-y-sodas': 'Bebidas', 'com-gaseosas-y-refrescos': 'Bebidas', 'com-cervezas-y-refajos': 'Bebidas',
    'com-acompanamientos': 'Acompañamientos',
  };
  return aliases[key] ?? name;
}

export function waiterCatalogCategories(_products: readonly CategorizedProduct[]) {
  return ['Combos', 'Bebidas', 'Adiciones', 'Todos'];
}

function orderedCatalogGroups(products: readonly CategorizedProduct[]) {
  const categories = [...new Set(products.filter(product => product.isActive).map(categoryLabel))];
  const preferred = ['Combos', 'Bebidas', 'Adiciones', 'Empaques', 'Insumos'];
  categories.sort((left, right) => {
    const rank = (name: string) => preferred.includes(name) ? preferred.indexOf(name) : preferred.length;
    return rank(left) - rank(right) || left.localeCompare(right, 'es');
  });
  return categories;
}

export function filterWaiterCatalog<T extends CategorizedProduct>(products: readonly T[], category: string, search = ''): T[] {
  const active = products.filter(product => product.isActive);
  const normalize = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es').trim();
  const term = normalize(search);
  const allCategories = category === 'Todos' || (!waiterCatalogCategories(active).includes(category) && !orderedCatalogGroups(active).includes(category));
  return active.filter(product => (allCategories || categoryLabel(product) === category) &&
    (!term || normalize(product.name).includes(term) || normalize(product.code).includes(term)));
}

const comboOrder = ['hamburguesa 2x1', 'doble todo', 'maxy family', 'hamburguesa sencilla', 'combo 1', 'triple todo', 'doble todo coca 400 ml'];
function waiterComboRank(name: string): number {
  const key = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\b2 x 1\b/g, '2x1').replace(/\bmaxi family\b/g, 'maxy family');
  const rank = comboOrder.indexOf(key);
  return rank < 0 ? comboOrder.length : rank;
}

const initialBeverages = ['coca cola original 1 5 l','coca cola original 400 ml','coca cola original 1 l','coca cola original 3 l','coca cola zero 400 ml','sprite original 1 5 l','quatro 1 5 l','sprite original 400 ml','quatro 400 ml','premio 1 5 l','manzana postobon 1 5 l','colombiana 1 5 l','uva postobon 1 5 l','kola postobon 1 5 l'];
function beverageInitialRank(product: CategorizedProduct): number {
  const name = product.name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const exact = initialBeverages.indexOf(name);
  if (exact >= 0) return exact;
  const slug = product.category.slug ?? '';
  if (slug === 'com-coca-cola' || slug === 'com-sprite' || slug === 'com-quatro' || /^premio /.test(name)) return 9.5;
  if (slug.startsWith('com-postobon-') || /postobon|colombiana|pepsi|jugo hit|mr tea|bretana/.test(name)) return 20;
  return 30;
}
function compareWaiterBeverages(a: CategorizedProduct,b: CategorizedProduct): number {
  const rank = (p: CategorizedProduct) => typeof p.waiterPopularityRank === 'number' && Number.isFinite(p.waiterPopularityRank) && p.waiterPopularityRank > 0 ? p.waiterPopularityRank : Number.MAX_SAFE_INTEGER;
  return rank(a)-rank(b) || beverageInitialRank(a)-beverageInitialRank(b) || a.name.localeCompare(b.name,'es-CO') || a.code.localeCompare(b.code,'es-CO');
}

/** Presentation order only: preserve all original search results and category aliases. */
export function groupWaiterCatalog<T extends CategorizedProduct>(products: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const product of products) {
    const category = categoryLabel(product);
    const group = groups.get(category) ?? [];
    group.push(product);
    groups.set(category, group);
  }
  return orderedCatalogGroups(products).flatMap(category => {
    const entries = groups.get(category);
    return entries?.length ? [{ category, products: category === 'Combos' ? [...entries].sort((a,b) => waiterComboRank(a.name) - waiterComboRank(b.name)) : category === 'Bebidas' ? [...entries].sort(compareWaiterBeverages) : entries }] : [];
  });
}
