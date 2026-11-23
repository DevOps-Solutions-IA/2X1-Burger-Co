import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

const sourceFile = resolve(import.meta.dirname, '../../docs/catalogo/catalogo-comercial-final-aprobado.json');
const targetFile = resolve(import.meta.dirname, '../../docs/catalogo/catalogo-skus-aprobados.json');
const sourceBytes = readFileSync(sourceFile);
const source = JSON.parse(sourceBytes.toString('utf8'));
const slug = value => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
  .replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');
const abbreviations = {
  'Hamburguesas':'HMB','Combos':'CMB','Adiciones':'ADI','Acompañamientos':'ACO','Coca-Cola':'COC',
  'Sprite':'SPR','Quatro':'QUA','Postobón – 400 ml':'P40','Postobón – 1,5 L':'P15',
  'Otras gaseosas y refrescos':'GAS','Aguas y aguas saborizadas':'AGU','Sodas saborizadas':'SOD',
  'Jugos naturales en agua – 16 oz':'JAG','Jugos naturales en leche – 16 oz':'JLE',
  'Limonadas naturales':'LIM','Jugos envasados y bebidas de té':'JEN',
  'Bebidas hidratantes y funcionales':'HID','Cervezas, refajos y micheladas':'CER',
  'Aguas y sodas':'AGS','Gaseosas y refrescos':'GRE','Jugos y bebidas':'JBE',
  'Cervezas y refajos':'CRF','Alimentos':'ALI',
};
const preparedCategories = new Set([
  'Hamburguesas','Combos','Adiciones','Acompañamientos',
  'Jugos naturales en agua – 16 oz','Jugos naturales en leche – 16 oz','Limonadas naturales','Alimentos',
]);
const recipeSources = new Map([
  ['Hamburguesa 2x1','CMB-DOS-POR-UNO'],
  ['Adición de Carne','PRD-ADICION-CARNE-100G'],
  ['Porción de Papas a la Francesa','PRD-PORCION-PAPAS-120G'],
]);
function prepared(row) { return preparedCategories.has(row.category) || /michelada/i.test(row.name); }
function brand(row) {
  if (row.category === 'Coca-Cola' || /Coca-Cola/i.test(row.name)) return 'COCA_COLA';
  if (row.category.startsWith('Postobón') || /Postobón/i.test(row.name)) return 'POSTOBON';
  if (/^Jugo Hit$/i.test(row.name)) return 'HIT';
  if (prepared(row)) return 'HOUSE';
  return 'OTHER';
}
if (source.products.length !== 96 || source.products.filter(x=>x.status === 'active').length !== 68
  || source.products.filter(x=>x.status === 'inactive').length !== 28) {
  throw Error('SOURCE_CATALOG_COUNT_INVALID');
}
const products = source.products.map((row, i) => {
  const sku = [abbreviations[row.category], slug(row.name).slice(0,38).replace(/-$/,''),
    String(i + 1).padStart(3,'0')].join('-');
  if (!abbreviations[row.category] || sku.length > 60 || row.sku !== null) throw Error('SOURCE_SKU_UNEXPECTED');
  const kind = prepared(row) ? 'PREPARED' : 'DIRECT_STOCK';
  return {
    sourceRow: i+1, sku, name: row.name, category:row.category, priceCop:row.priceCop,
    status:row.status, brand:brand(row), kind,
    commercialStock:row.stock,
    stockTreatment: kind==='PREPARED' ? 'RECIPE_MANAGED_SOURCE_QUANTITY_NOT_PHYSICAL_STOCK'
      : row.stock.state==='recorded' ? 'DIRECT_PHYSICAL_STOCK' : 'NO_VERIFIED_DIRECT_QUANTITY_BLOCK_SALES',
    recipeCopyFrom: recipeSources.get(row.name) && row.status === 'active' ? recipeSources.get(row.name) : null,
  };
});
if(new Set(products.map(p=>p.sku)).size!==96) throw Error('DUPLICATE_SKU');
const manifest = {
  version:1, generatedFrom:source.authority.filename, sourcePdfSha256:source.authority.sha256,
  sourceJsonSha256:createHash('sha256').update(sourceBytes).digest('hex'),
  policy:{
    source:'owner_approved_commercial_catalog',
    newCommercialIdentifiers:true,
    preserveHistoricalProductRows:true,
    preserveIngredientsAndRecipes:true,
    excludedNeverSell:true,
    sharedStockNeverDuplicated:true,
    productionWritesForbidden:true,
    preparedSnapshotIsNotPhysicalStock:true,
  },
  products, excluded:source.excluded.map(p=>p.name),
  sharedReferences:source.sharedReferences,
};
const result=JSON.stringify(manifest,null,2)+'\n';
if (process.argv.includes('--check')) {
  if (readFileSync(targetFile,'utf8')!==result) throw Error('SKU_MANIFEST_STALE');
  console.log('SKU_MANIFEST_OK', products.length, new Set(products.map(p=>p.sku)).size);
} else {
  writeFileSync(targetFile,result);
  console.log('SKU_MANIFEST_GENERATED', products.length,
    'prepared',products.filter(p=>p.kind==='PREPARED').length,
    'direct',products.filter(p=>p.kind==='DIRECT_STOCK').length,
    'withRecipeSource',products.filter(p=>p.recipeCopyFrom).length);
}
