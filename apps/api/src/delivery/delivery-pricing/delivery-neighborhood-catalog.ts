import { normalizeLocalZoneText } from '../providers/local-zone-match';

export type DeliveryNeighborhood = { zone: number; fee: number | null; name: string };
export const DELIVERY_NEIGHBORHOOD_CATALOG_VERSION = 'jamundi-owner-20261211-v1';
export const deliveryNeighborhoodCatalog: readonly DeliveryNeighborhood[] = [
  {
    "zone": 1,
    "fee": 5000,
    "name": "Anturios"
  },
  {
    "zone": 1,
    "fee": 5000,
    "name": "Conjuntos de Parque Natura"
  },
  {
    "zone": 1,
    "fee": 5000,
    "name": "Recanto"
  },
  {
    "zone": 1,
    "fee": 5000,
    "name": "Riberas del Rosario"
  },
  {
    "zone": 1,
    "fee": 5000,
    "name": "Ventino"
  },
  {
    "zone": 1,
    "fee": 5000,
    "name": "Verona"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Almendros de Verde Alfaguara"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Arboleda"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Azora"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Bambú"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Carbonero"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Casa Campo"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Casaterra"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Casavento"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Casazul"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Entrelagos"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Guaduales de Verde Alfaguara"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Lagos de Verde Alfaguara"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Los Naranjos (Manzana 1 a la 6)"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Miralagos"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Palmeras de Verde Alfaguara"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Palmetum"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Sachamate"
  },
  {
    "zone": 2,
    "fee": 6000,
    "name": "Tángalos de Verde Alfaguara"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Acacias"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Barrio Piloto"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Bello Horizonte"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Cantabria"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Centenario"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Ciro Velasco"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Ciudad Sur"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Conjunto Cerrado Portal de Jamundí"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Conjunto Residencial Madeira"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "El Jardín"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "El Porvenir"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "El Rosario"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "El Samán"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Hojarasca"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Juan de Ampudia"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "La Esmeralda"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "La Estación"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Makunaima"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Oporto"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Palo Santo"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Parque de Castilla"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Portal de Jamundí"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Portal del Jordán"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Quintas de Bolívar"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "San Cayetano"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Siglo XXI"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Simón Bolívar"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Socorro"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Torres de Jamundí"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Villa de Altagracia"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Villa del Sol"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Villa Mónica"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Villa Paulina 1 y 2"
  },
  {
    "zone": 3,
    "fee": 7000,
    "name": "Villa Tatiana"
  },
  {
    "zone": 4,
    "fee": 8000,
    "name": "Aqua Forestal"
  },
  {
    "zone": 4,
    "fee": 8000,
    "name": "Caminos de Pangola"
  },
  {
    "zone": 4,
    "fee": 8000,
    "name": "Campos de Pangola"
  },
  {
    "zone": 4,
    "fee": 8000,
    "name": "Condominio Forestal Sun"
  },
  {
    "zone": 4,
    "fee": 8000,
    "name": "Mirador del Río"
  },
  {
    "zone": 4,
    "fee": 8000,
    "name": "Paisajes de Pangola"
  },
  {
    "zone": 4,
    "fee": 8000,
    "name": "Paraíso de Pangola"
  },
  {
    "zone": 4,
    "fee": 8000,
    "name": "Paseo de Pangola"
  },
  {
    "zone": 4,
    "fee": 8000,
    "name": "San Marino"
  },
  {
    "zone": 4,
    "fee": 8000,
    "name": "Senderos de las Mercedes"
  },
  {
    "zone": 4,
    "fee": 8000,
    "name": "Surcos de Pangola"
  },
  {
    "zone": 4,
    "fee": 8000,
    "name": "Verdi"
  },
  {
    "zone": 4,
    "fee": 8000,
    "name": "Villa de las Mercedes"
  },
  {
    "zone": 5,
    "fee": 9000,
    "name": "Country Plaza 1 y 2"
  },
  {
    "zone": 5,
    "fee": 9000,
    "name": "Sol de la Arboleda"
  },
  {
    "zone": 5,
    "fee": 9000,
    "name": "Sol de la Llanura"
  },
  {
    "zone": 5,
    "fee": 9000,
    "name": "Sol de la Primavera"
  },
  {
    "zone": 5,
    "fee": 9000,
    "name": "Sol del Bosque"
  },
  {
    "zone": 5,
    "fee": 9000,
    "name": "Sol del Campo"
  },
  {
    "zone": 5,
    "fee": 9000,
    "name": "Solares de Sachamate"
  },
  {
    "zone": 5,
    "fee": 9000,
    "name": "Solares del Country"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Almendros de Belicia"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Arbore Country"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Ciudad Country"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Condominio Campestre Las Mercedes"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Condominio El Maná"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "C. Residencial Bosque Encantado Sur"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Entrevientos"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Fontana"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Guaduales de las Mercedes"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Hontanar"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "La Morada (Etapa 1 a la 6)"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "La Morada Condominio Club"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Manantial de las Mercedes"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Portales de Verde Horizonte"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Remansos del Jordán"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Riberas de las Mercedes"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Rincón de las Mercedes"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Samanes de la Morada"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Senderos de la Morada 1"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Senderos de Verde Horizonte"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Valle del Río"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Valle Verde"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Verde Horizonte"
  },
  {
    "zone": 6,
    "fee": 10000,
    "name": "Villas del Parque"
  },
  {
    "zone": 7,
    "fee": 12000,
    "name": "Bosque de Verde Horizonte"
  },
  {
    "zone": 7,
    "fee": 12000,
    "name": "Club de Campo La Morada"
  },
  {
    "zone": 7,
    "fee": 12000,
    "name": "Condominio Campestre El Privilegio"
  },
  {
    "zone": 7,
    "fee": 12000,
    "name": "La Mezquita de la Morada"
  },
  {
    "zone": 7,
    "fee": 12000,
    "name": "La Morada (Etapa 7 a la 12)"
  },
  {
    "zone": 7,
    "fee": 12000,
    "name": "Océano Verde"
  },
  {
    "zone": 7,
    "fee": 12000,
    "name": "Paraíso de la Morada"
  },
  {
    "zone": 7,
    "fee": 12000,
    "name": "Pradera de Verde Horizonte"
  },
  {
    "zone": 7,
    "fee": 12000,
    "name": "Remansos de la Morada"
  },
  {
    "zone": 7,
    "fee": 12000,
    "name": "Senderos de la Morada 2"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Portales del Castillo"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Llanuras del Castillo"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Palmares del Castillo"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Paisajes del Castillo"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Bosques del Castillo"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Ceibas del Castillo"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Robles del Castillo"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Acacias del Castillo"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Almendros del Castillo"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Samanes del Castillo"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Cedros del Castillo"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Praderas del Castillo (1, 2, 3, 4, 5)"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Herrerías del Castillo (1, 2, 3, 4, 5)"
  },
  {
    "zone": 8,
    "fee": 15000,
    "name": "Colinas de Miravalle 3"
  },
  {
    "zone": 9,
    "fee": 17000,
    "name": "Rosales del Castillo"
  },
  {
    "zone": 9,
    "fee": 17000,
    "name": "Camelias del Castillo"
  },
  {
    "zone": 9,
    "fee": 17000,
    "name": "Violetas del Castillo"
  },
  {
    "zone": 9,
    "fee": 17000,
    "name": "Tulipanes del Castillo"
  },
  {
    "zone": 9,
    "fee": 17000,
    "name": "Girasoles del Castillo"
  },
  {
    "zone": 9,
    "fee": 17000,
    "name": "Azucenas del Castillo"
  },
  {
    "zone": 9,
    "fee": 17000,
    "name": "Pellares del Castillo"
  },
  {
    "zone": 9,
    "fee": 17000,
    "name": "Tucanes del Castillo"
  },
  {
    "zone": 9,
    "fee": 17000,
    "name": "Colinas de Miravalle 1"
  },
  {
    "zone": 10,
    "fee": null,
    "name": "Alborada 1 y 2"
  },
  {
    "zone": 10,
    "fee": null,
    "name": "Alegra"
  }
];

const groupedAliases: Record<string, string[]> = {
  'Los Naranjos (Manzana 1 a la 6)': Array.from({ length: 6 }, (_, i) => 'Los Naranjos Manzana ' + (i + 1)),
  'Villa Paulina 1 y 2': ['Villa Paulina 1', 'Villa Paulina 2'],
  'Country Plaza 1 y 2': ['Country Plaza 1', 'Country Plaza 2'],
  'La Morada (Etapa 1 a la 6)': Array.from({ length: 6 }, (_, i) => 'La Morada Etapa ' + (i + 1)),
  'La Morada (Etapa 7 a la 12)': Array.from({ length: 6 }, (_, i) => 'La Morada Etapa ' + (i + 7)),
  'Praderas del Castillo (1, 2, 3, 4, 5)': Array.from({ length: 5 }, (_, i) => 'Praderas del Castillo ' + (i + 1)),
  'Herrerías del Castillo (1, 2, 3, 4, 5)': Array.from({ length: 5 }, (_, i) => 'Herrerías del Castillo ' + (i + 1)),
  'Alborada 1 y 2': ['Alborada 1', 'Alborada 2'],
};

export function findDeliveryNeighborhood(name: string | null | undefined) {
  const value = normalizeLocalZoneText(name);
  if (!value) return undefined;
  return deliveryNeighborhoodCatalog.find(row => normalizeLocalZoneText(row.name) === value ||
    groupedAliases[row.name]?.some(alias => normalizeLocalZoneText(alias) === value));
}
