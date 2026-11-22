import { afterQuietHours } from './nudges.ts';
import type { Grocery } from './records.ts';
import type { Push } from './reminders.ts';

export const BODY_BUDGET = 40;
const IDLE_MS = 5 * 60_000;
const TRIP_IDLE_MS = 60_000;
const CAP_MS = 30 * 60_000;

export interface GroceryChange {
  before: Grocery | null;
  after: Grocery | null;
}

type Edit = 'added' | 'removed' | 'edited';
type Status = Grocery['status'] | 'absent';

const TRANSITIONS: Record<Status, Partial<Record<Status, Edit>>> = {
  absent: { needed: 'added' },
  needed: { absent: 'removed', stocked: 'removed', needed: 'edited' },
  cart: {},
  stocked: { needed: 'added' },
};

export function classifyGroceryEdit({ before, after }: GroceryChange): Edit | null {
  const edit = TRANSITIONS[before?.status ?? 'absent'][after?.status ?? 'absent'];
  if (edit === 'edited' && before?.qty === after?.qty) return null;
  return edit ?? null;
}

const WORDING = [
  { edit: 'added', verb: 'ajouté' },
  { edit: 'removed', verb: 'retiré' },
  { edit: 'edited', verb: 'modifié' },
] as const;
const frenchList = new Intl.ListFormat('fr');
const articles = (count: number) => `${count} ${count === 1 ? 'article' : 'articles'}`;

function clause(verb: string, names: readonly string[], shown: number): string {
  if (shown === 0) return `${verb} ${articles(names.length)}`;
  const rest = names.length - shown;
  const list = names.slice(0, shown);
  if (rest > 0) list.push(`${rest} ${rest === 1 ? 'autre' : 'autres'}`);
  return `${verb} ${frenchList.format(list)}`;
}

function clauseForms(verb: string, names: readonly string[]): string[] {
  const forms: string[] = [];
  let shortest = Infinity;
  for (let shown = Math.min(names.length, BODY_BUDGET); shown >= 0; shown -= 1) {
    const text = clause(verb, names, shown);
    const length = [...text].length;
    if (length >= shortest) continue;
    forms.push(text);
    shortest = length;
  }
  return forms;
}

export function groceryDigestPush(
  authors: readonly string[],
  changes: readonly GroceryChange[],
): Push | null {
  if (authors.length === 0) return null;
  const names: Record<Edit, string[]> = { added: [], removed: [], edited: [] };
  let total = 0;
  for (const change of changes) {
    const edit = classifyGroceryEdit(change);
    if (!edit) continue;
    names[edit].push((edit === 'removed' ? change.before : change.after)!.name);
    total += 1;
  }
  if (total === 0) return null;

  const clauses = WORDING.flatMap(({ edit, verb }) => {
    const items = names[edit];
    return items.length ? [{ count: items.length, forms: clauseForms(verb, items), form: 0 }] : [];
  });
  const reductionOrder = clauses.toSorted((a, b) => b.count - a.count);
  const prefix = `${frenchList.format(authors)} ${authors.length === 1 ? 'a' : 'ont'} `;
  let body: string;
  for (;;) {
    body = prefix + clauses.map(({ forms, form }) => forms[form]).join(', ');
    if ([...body].length <= BODY_BUDGET) break;
    const next = reductionOrder.find(({ forms, form }) => form + 1 < forms.length);
    if (!next) {
      // One count per kind is still too long: a single count is shorter only across kinds.
      if (clauses.length > 1) body = `${prefix}modifié ${articles(total)}`;
      break;
    }
    next.form += 1;
  }

  return { title: '🛒 Liste de courses', body, url: '/courses' };
}

export function groceryDigestDue(
  { firstAt, lastAt }: { firstAt: number; lastAt: number },
  tripActive: boolean,
  now: number,
  timeZone: string,
): number {
  const idle = tripActive ? TRIP_IDLE_MS : IDLE_MS;
  const due = Math.min(lastAt + idle, firstAt + CAP_MS);
  return afterQuietHours(Math.max(due, now), timeZone);
}
