import { useState } from 'react';

import {
  AISLES,
  aisleIdSchema,
  groceryId,
  guessAisle,
  shoppingSections,
  splitInTwo,
} from '../../shared/groceries.ts';
import type { AisleId } from '../../shared/groceries.ts';
import type { Grocery } from '../../shared/records.ts';
import { WithAccount } from '../account/WithAccount.tsx';
import type { HomeData } from '../data/db.ts';
import {
  addGrocery,
  editGrocery,
  endTrip,
  forgetGrocery,
  moveGrocery,
  releaseAisle,
  saveClaim,
  useGroceries,
} from '../data/groceries.ts';
import { useHousehold } from '../data/household.ts';
import type { HouseholdView } from '../data/household.ts';
import { Avatar, Check, displayName } from '../ui/bits.tsx';
import { Sheet, SheetClose, SheetTitle } from '../ui/Sheet.tsx';
import { showToast } from '../ui/Toast.tsx';

type Mode = 'list' | 'shop';

export function GroceriesPage() {
  return (
    <WithAccount>{({ userId, data }) => <Groceries userId={userId} data={data} />}</WithAccount>
  );
}

function Groceries({ userId, data }: { userId: string; data: HomeData }) {
  const home = useHousehold(data, userId);
  const groceries = useGroceries(data);
  if (!home.ready || !groceries.ready)
    return (
      <main className="page">
        <h1>Courses</h1>
        <p className="hint">Chargement…</p>
      </main>
    );
  return <Courses home={home} data={data} items={groceries.items} claims={groceries.claims} />;
}

function Courses({
  home,
  data,
  items,
  claims,
}: {
  home: HouseholdView;
  data: HomeData;
  items: Grocery[];
  claims: ReturnType<typeof useGroceries>['claims'];
}) {
  const [selectedMode, setMode] = useState<Mode | null>(null);
  const mode =
    selectedMode ??
    (items.some((item) => item.status === 'cart') || claims.length > 0 ? 'shop' : 'list');
  const [name, setName] = useState('');
  const [chosenAisle, setChosenAisle] = useState<AisleId>();
  const [editing, setEditing] = useState<string | null>(null);
  const aisle = chosenAisle ?? guessAisle(name, items);
  const cartCount = items.filter((item) => item.status === 'cart').length;
  const activeCount = items.filter((item) => item.status !== 'stocked').length;
  const stocked = items
    .filter((item) => item.status === 'stocked')
    .toSorted((a, b) => a.name.localeCompare(b.name, 'fr'));
  const matches = name.trim()
    ? stocked.filter((item) => item.id.includes(groceryId(name))).slice(0, 5)
    : [];
  const target = items.find((item) => item.id === editing);
  const sections =
    mode === 'shop'
      ? shoppingSections(items, claims, home.me)
      : shoppingSections(items, [], home.me);

  function toggleCart(id: string) {
    const current = data.groceries.get(id);
    if (current) moveGrocery(data, id, current.status === 'cart' ? 'needed' : 'cart', home.me);
  }

  function resetAdd() {
    setName('');
    setChosenAisle(undefined);
  }

  return (
    <main className="page groceries">
      <header className="title">
        <h1>Courses</h1>
      </header>
      <div className="seg grocery-modes" aria-label="Vue des courses">
        {(
          [
            ['list', 'Liste'],
            ['shop', 'Magasin'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => setMode(value)}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === 'list' && (
        <section className="grocery-add">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!groceryId(name)) return;
              addGrocery(data, name, home.me, aisle);
              resetAdd();
            }}
          >
            <label className="hidden" htmlFor="grocery-name">
              Ajouter un produit
            </label>
            <div className="grocery-entry">
              <input
                id="grocery-name"
                className="input"
                value={name}
                maxLength={80}
                autoComplete="off"
                placeholder="Ajouter un produit"
                enterKeyHint="done"
                onChange={(event) => {
                  setName(event.target.value);
                  setChosenAisle(undefined);
                }}
              />
              <button className="text-button" disabled={!groceryId(name)} type="submit">
                Ajouter
              </button>
            </div>
            <label className="grocery-aisle-chip">
              <span className="hidden">Rayon du produit</span>
              <select
                value={aisle}
                onChange={(event) => setChosenAisle(aisleIdSchema.parse(event.target.value))}
              >
                {AISLES.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </form>
          {matches.length > 0 && (
            <ul className="list grocery-matches">
              {matches.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="item"
                    onClick={() => {
                      addGrocery(data, item.name, home.me, item.aisle);
                      resetAdd();
                    }}
                  >
                    <span className="body">
                      <span className="what">{item.name}</span>
                    </span>
                    <span className="end">Ajouter</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {mode === 'shop' && (
        <section className="grocery-progress">
          <p aria-live="polite">
            {cartCount} / {activeCount} dans le panier
          </p>
          {claims.length === 0 &&
            activeCount > cartCount &&
            home.members
              .filter((member) => member.id !== home.me)
              .map((member) => (
                <button
                  type="button"
                  className="text-button"
                  key={member.id}
                  onClick={() => {
                    for (const claim of splitInTwo(items, [home.me, member.id]))
                      saveClaim(data, claim);
                  }}
                >
                  Partager avec {member.name}
                </button>
              ))}
        </section>
      )}
      {activeCount === 0 && <p className="note">La liste est vide. Qu'est-ce qu'il manque ?</p>}
      {sections.map((section) => (
        <section key={section.aisle.id} className="grocery-section">
          <div className="grocery-section-head">
            <h2 className="lbl">
              {section.aisle.label}
              {mode === 'shop' && section.taker && (
                <>
                  <span className="hidden">, {displayName(home, section.taker)}</span>
                  <Avatar home={home} id={section.taker} />
                </>
              )}
            </h2>
            {mode === 'shop' && (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  if (section.taker === home.me) releaseAisle(data, section.aisle.id);
                  else saveClaim(data, { aisle: section.aisle.id, by: home.me });
                }}
              >
                {section.taker === home.me ? 'Rendre' : 'Je prends'}
              </button>
            )}
          </div>
          <ul className="list">
            {section.items.map((item) => (
              <li
                className={'item grocery-row' + (item.status === 'cart' ? ' grocery-cart' : '')}
                key={item.id}
              >
                <button
                  type="button"
                  className="grocery-open"
                  // In the store the whole row ticks; the checkbox stays the accessible control.
                  tabIndex={mode === 'shop' ? -1 : undefined}
                  aria-hidden={mode === 'shop' || undefined}
                  aria-label={[item.name, item.qty, displayName(home, item.by)]
                    .filter(Boolean)
                    .join(', ')}
                  onClick={() => (mode === 'shop' ? toggleCart(item.id) : setEditing(item.id))}
                >
                  <span className="body">
                    <span className="what">{item.name}</span>
                    {item.qty && <span className="sub">{item.qty}</span>}
                  </span>
                  {mode === 'list' && <Avatar home={home} id={item.by} />}
                </button>
                {mode === 'shop' && (
                  <Check
                    checked={item.status === 'cart'}
                    label={
                      item.status === 'cart'
                        ? 'Retirer du panier ' + item.name
                        : 'Mettre au panier ' + item.name
                    }
                    member={home.memberOf.get(item.by)}
                    onToggle={() => toggleCart(item.id)}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {mode === 'list' && stocked.length > 0 && (
        <details className="archived">
          <summary>Déjà achetés ({stocked.length})</summary>
          <ul className="list">
            {stocked.map((item) => (
              <li key={item.id} className="item">
                <button
                  type="button"
                  className="grocery-open"
                  onClick={() => addGrocery(data, item.name, home.me, item.aisle)}
                >
                  <span className="body">
                    <span className="what">{item.name}</span>
                    <span className="sub">Ajouter à la liste</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="text-button quiet"
                  aria-label={'Modifier ' + item.name}
                  onClick={() => setEditing(item.id)}
                >
                  Modifier
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {mode === 'shop' && (cartCount > 0 || claims.length > 0) && (
        <button
          type="button"
          className="primary grocery-finish"
          onClick={() => {
            endTrip(data);
            setMode(null);
            showToast('Courses terminées', 'Les produits restants restent dans la liste.');
          }}
        >
          Terminer les courses
        </button>
      )}
      <Sheet open={!!target} onClose={() => setEditing(null)}>
        {target && (
          <GroceryEditor
            key={target.id}
            item={target}
            data={data}
            home={home}
            onClose={() => setEditing(null)}
          />
        )}
      </Sheet>
    </main>
  );
}

function GroceryEditor({
  item,
  data,
  home,
  onClose,
}: {
  item: Grocery;
  data: HomeData;
  home: HouseholdView;
  onClose: () => void;
}) {
  const [qty, setQty] = useState(item.qty ?? '');
  const [aisle, setAisle] = useState(item.aisle);
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        editGrocery(data, item.id, { qty, aisle });
        onClose();
      }}
    >
      <SheetTitle className="sheet-title">{item.name}</SheetTitle>
      <label className="field">
        <span className="lbl">Quantité</span>
        <input
          className="input"
          value={qty}
          maxLength={30}
          placeholder="Ex. 2 bouteilles"
          onChange={(event) => setQty(event.target.value)}
        />
      </label>
      <label className="field">
        <span className="lbl">Rayon</span>
        <select
          className="input"
          value={aisle}
          onChange={(event) => setAisle(aisleIdSchema.parse(event.target.value))}
        >
          {AISLES.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <div className="form-actions">
        <button type="submit" className="primary">
          Enregistrer
        </button>
        {item.status !== 'stocked' && (
          <button
            type="button"
            className="text-button"
            onClick={() => {
              moveGrocery(data, item.id, 'stocked', home.me);
              onClose();
            }}
          >
            Retirer de la liste
          </button>
        )}
        <div className="split">
          <SheetClose className="text-button quiet">Annuler</SheetClose>
          <button
            type="button"
            className="text-button quiet"
            onClick={() => {
              forgetGrocery(data, item.id);
              onClose();
            }}
          >
            Oublier
          </button>
        </div>
      </div>
    </form>
  );
}
