import * as z from 'zod/mini';

import type { Claim, Grocery, MemberId } from './records.ts';

export const AISLES = [
  { id: 'fruits-legumes', label: 'Fruits et légumes' },
  { id: 'boulangerie', label: 'Boulangerie' },
  { id: 'boucherie', label: 'Boucherie, poisson' },
  { id: 'frais', label: 'Frais' },
  { id: 'epicerie-salee', label: 'Épicerie salée' },
  { id: 'epicerie-sucree', label: 'Épicerie sucrée' },
  { id: 'boissons', label: 'Boissons' },
  { id: 'surgeles', label: 'Surgelés' },
  { id: 'hygiene', label: 'Hygiène, beauté' },
  { id: 'maison', label: 'Entretien, maison' },
  { id: 'autre', label: 'Autre' },
] as const;
export const aisleIdSchema = z.enum(AISLES.map((aisle) => aisle.id));
export type AisleId = z.infer<typeof aisleIdSchema>;

export function groceryId(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

const KEYWORDS: Partial<Record<AisleId, string>> = {
  'fruits-legumes':
    'pomme pommes poire poires banane bananes tomate tomates carotte carottes salade courgette courgettes oignon oignons ail citron orange fraise avocat concombre patate',
  boulangerie: 'pain baguette brioche croissant croissants',
  boucherie: 'poulet boeuf porc veau steak jambon saucisse poisson saumon thon',
  frais: 'lait beurre creme yaourt yaourts fromage oeuf oeufs mozzarella emmental comte',
  'epicerie-salee':
    'riz pates lentilles semoule farine sel poivre huile vinaigre moutarde conserve pois haricots',
  'epicerie-sucree': 'sucre chocolat biscuits biscuit confiture miel cereales compote cacao',
  boissons: 'eau jus soda biere vin cafe the',
  surgeles: 'surgeles surgele glace glaces sorbet',
  hygiene: 'savon shampoing shampooing dentifrice deodorant couches coton',
  maison: 'lessive eponge eponges nettoyant vaisselle sacs',
};

export function guessAisle(name: string, known: readonly Grocery[]): AisleId {
  const id = groceryId(name);
  const remembered = known.find((item) => item.id === id);
  if (remembered) return remembered.aisle;
  const words = id.split(/[^a-z0-9]+/);
  for (const aisle of AISLES) {
    if (KEYWORDS[aisle.id]?.split(' ').some((word) => words.includes(word))) return aisle.id;
  }
  return 'autre';
}

export function splitInTwo(items: readonly Grocery[], members: [MemberId, MemberId]): Claim[] {
  const counts = AISLES.map((aisle) => ({
    aisle: aisle.id,
    count: items.filter((item) => item.status === 'needed' && item.aisle === aisle.id).length,
  })).filter((entry) => entry.count > 0);
  const total = counts.reduce((sum, entry) => sum + entry.count, 0);
  let cut = counts.length;
  let best = Infinity;
  let left = 0;
  for (let i = 1; i <= counts.length; i++) {
    left += counts[i - 1]!.count;
    if (counts.length > 1 && i === counts.length) break;
    const difference = Math.abs(total - 2 * left);
    if (difference < best) {
      best = difference;
      cut = i;
    }
  }
  return counts.map((entry, index) => ({ aisle: entry.aisle, by: members[index < cut ? 0 : 1] }));
}

export function shoppingSections(
  items: readonly Grocery[],
  claims: readonly Claim[],
  me: MemberId,
) {
  const rank = (taker: MemberId | undefined) => (taker === me ? 0 : taker === undefined ? 1 : 2);
  const takers = new Map(claims.map((claim) => [claim.aisle, claim.by]));
  return AISLES.map((aisle) => ({
    aisle,
    taker: takers.get(aisle.id),
    items: items
      .filter((item) => item.aisle === aisle.id && item.status !== 'stocked')
      .toSorted((a, b) => a.name.localeCompare(b.name, 'fr') || a.id.localeCompare(b.id)),
  }))
    .filter((section) => section.items.length > 0)
    .toSorted((a, b) => rank(a.taker) - rank(b.taker));
}

export function finishTrip(items: readonly Grocery[], claims: readonly Claim[]) {
  return {
    items: items
      .filter((item) => item.status === 'cart')
      .map((item): Grocery => Object.assign({}, item, { status: 'stocked' as const })),
    deleteClaims: claims.map((claim) => claim.aisle),
  };
}
