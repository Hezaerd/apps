/**
 * Scroll spy for the "On this page" lists.
 *
 * Starlight marks a heading as current only while it crosses a thin band under the header. A
 * section near the end of a page can't scroll that far up, so on short pages the last entries
 * never light up. Here the current entry is the last heading above a line a third of the way down
 * the window, and once the page is scrolled to the bottom, the last heading in view wins. A link
 * someone clicks stays current until they scroll by hand.
 *
 * It takes over Starlight's own `starlight-toc` elements by swapping their `current` setter, so
 * the markup, styles and mobile summary stay Starlight's.
 */

type TocElement = HTMLElement & { current: HTMLAnchorElement };
type Setter = (this: TocElement, link: HTMLAnchorElement) => void;

const tags = ['starlight-toc', 'mobile-starlight-toc'];
const setters = new Map<string, Setter>();

/** Walk the prototype chain for the `current` setter a class defines or inherits. */
function findSetter(proto: object | null): Setter | undefined {
  while (proto) {
    const set = Object.getOwnPropertyDescriptor(proto, 'current')?.set;
    if (set) return set as Setter;
    proto = Object.getPrototypeOf(proto);
  }
  return undefined;
}

/** Make Starlight's observer a no-op and keep the real setter for ourselves. */
function takeOver(tag: string, ctor: CustomElementConstructor) {
  const set = findSetter(ctor.prototype);
  if (!set) return false;
  setters.set(tag, set);
  Object.defineProperty(ctor.prototype, 'current', { configurable: true, set() {} });
  return true;
}

function setCurrent(el: TocElement, tag: string, link: HTMLAnchorElement) {
  setters.get(tag)?.call(el, link);
}

let pinned: string | null = null;

function update() {
  const doc = document.documentElement;
  const atBottom =
    window.scrollY > 0 && window.innerHeight + window.scrollY >= doc.scrollHeight - 2;
  const line = window.innerHeight / 3;

  for (const tag of setters.keys()) {
    for (const el of document.querySelectorAll<TocElement>(tag)) {
      const links = [...el.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')];
      const entries = links
        .map((link) => ({
          link,
          heading: document.getElementById(decodeURIComponent(link.hash.slice(1))),
        }))
        .filter(
          (entry): entry is { link: HTMLAnchorElement; heading: HTMLElement } => !!entry.heading,
        );
      if (!entries.length) continue;

      let current = entries[0]!;
      const pin = pinned && entries.find((entry) => entry.link.hash === pinned);
      if (pin) {
        current = pin;
      } else {
        for (const entry of entries) {
          const top = entry.heading.getBoundingClientRect().top;
          if (top <= line || (atBottom && top < window.innerHeight)) current = entry;
        }
      }
      setCurrent(el, tag, current.link);
    }
  }
}

let frame = 0;
const schedule = () => {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(update);
};

/** Only a scroll the reader starts unpins a clicked link, not the jump the click itself causes. */
const unpin = () => {
  if (pinned) {
    pinned = null;
    schedule();
  }
};

for (const tag of tags) {
  void customElements.whenDefined(tag).then((ctor) => {
    if (takeOver(tag, ctor)) schedule();
  });
}

pinned = location.hash || null;
addEventListener('scroll', schedule, { passive: true });
addEventListener('resize', schedule, { passive: true });
addEventListener('hashchange', () => {
  pinned = location.hash || null;
  schedule();
});
addEventListener('click', (event) => {
  const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>(
    tags.map((tag) => `${tag} a[href^="#"]`).join(),
  );
  if (link) {
    pinned = link.hash;
    schedule();
  }
});
for (const type of ['wheel', 'touchmove', 'keydown'] as const) {
  addEventListener(type, unpin, { passive: true });
}
