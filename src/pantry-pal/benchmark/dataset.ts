import { createHash } from 'node:crypto';

/** The approved "typical household" dataset; every number is per household. */
export const DATASET = {
  lists: 10,
  largestActive: 70,
  largestFavorites: 7,
  largestCrossedOff: 30,
  otherListItems: 400,
  deletedItems: 500,
  suggestions: 300,
  changedItems: 50,
  offlineAdds: 13,
  offlineCrossOffs: 12,
} as const;

export const LARGEST_ITEMS = DATASET.largestActive + DATASET.largestCrossedOff;
export const LIVE_ITEMS = LARGEST_ITEMS + DATASET.otherListItems;

/** Bumped whenever the generated rows change, so results of different datasets are never compared. */
export const SEED_VERSION = 1;

const QUALIFIERS = [
  'Baby',
  'Canned',
  'Dried',
  'Fresh',
  'Frozen',
  'Ground',
  'Large',
  'Mild',
  'Organic',
  'Plain',
  'Raw',
  'Roasted',
  'Salted',
  'Sliced',
  'Smoked',
];

const FOODS = [
  'Apples',
  'Beans',
  'Bread',
  'Carrots',
  'Cheese',
  'Chicken',
  'Corn',
  'Garlic',
  'Lentils',
  'Mango',
  'Noodles',
  'Oats',
  'Onions',
  'Peas',
  'Peppers',
  'Rice',
  'Spinach',
  'Tomatoes',
  'Tuna',
  'Yogurt',
];

const LIST_NAMES = [
  'Weekly Shop',
  'Farmers Market',
  'Hardware',
  'Pharmacy',
  'Party',
  'Camping',
  'Bakery',
  'Pet Supplies',
  'Bulk Store',
  'Holiday',
];

/** Coprime to the number of names, so `i * STRIDE` visits every name once in a mixed order. */
const STRIDE = 7;

export type HouseholdKey = 'a' | 'b';

/** Household B's names differ, so a name of B in an A response is visible as a leak. */
const NAME_SUFFIX: Record<HouseholdKey, string> = { a: '', b: ' Control' };

export function itemNames(household: HouseholdKey): string[] {
  const all = QUALIFIERS.flatMap((qualifier) =>
    FOODS.map((food) => `${qualifier} ${food}${NAME_SUFFIX[household]}`),
  );
  return all.map((_, index) => all[(index * STRIDE) % all.length]!);
}

export function listNames(household: HouseholdKey): string[] {
  return LIST_NAMES.map((name) => `${name}${NAME_SUFFIX[household]}`);
}

/** A stable, well-formed UUID derived from the label. */
export function deterministicId(label: string): string {
  const hex = createHash('sha256').update(label).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}
