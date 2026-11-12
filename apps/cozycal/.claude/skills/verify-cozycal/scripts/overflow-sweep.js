/* oxlint-disable unicorn/consistent-function-scoping -- one block, so pasting the file into preview_evaluate twice does not redeclare */
/* oxlint-disable no-await-in-loop -- each state must settle before it is scanned */
{
  const ALLOWED = [
    {
      why: 'text longer than its input scrolls inside the input',
      test: (p) => p.kind === 'clipped' && p.el === 'input.input',
    },
    {
      why: 'the decoration tray sticker shelf scrolls sideways, so its stickers sit past its edge',
      test: (p) => !!p.node.closest('.tray-shelf'),
    },
  ];
  const WIDTHS = [320, 360, 375, 390, 430, 640, 768, 820];

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const label = (e) =>
    e.tagName.toLowerCase() +
    (typeof e.className === 'string' && e.className.trim()
      ? '.' + e.className.trim().split(/\s+/).join('.')
      : '');

  const scan = (win) => {
    const doc = win.document;
    const vw = doc.documentElement.clientWidth;
    const found = [];
    for (const e of doc.querySelectorAll('body *')) {
      const c = win.getComputedStyle(e);
      if (c.display === 'none' || c.visibility === 'hidden') continue;
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      // A box of one pixel is hidden on purpose: screen-reader text, or a form value behind a
      // custom control.
      if (r.width <= 1 && r.height <= 1) continue;
      const el = label(e);
      if (r.right > vw + 0.5 || r.left < -0.5)
        found.push({
          node: e,
          kind: 'offscreen',
          el,
          left: Math.round(r.left),
          right: Math.round(r.right),
        });
      const over = e.scrollWidth - e.clientWidth;
      if (over > 1 && /auto|scroll/.test(c.overflowX))
        found.push({ node: e, kind: 'scrolls-x', el, over });
      else if (over > 1 && /hidden|clip/.test(c.overflowX) && c.textOverflow !== 'ellipsis')
        found.push({ node: e, kind: 'clipped', el, over });
      else if (over > 8 && c.overflowX === 'visible' && c.display !== 'inline')
        found.push({ node: e, kind: 'spills', el, over });
    }
    const flagged = found.filter((p) => !ALLOWED.some((a) => a.test(p)));
    // An overflowing child makes every ancestor spill too; report only the innermost elements.
    const problems = flagged
      .filter((p) => !flagged.some((q) => q.node !== p.node && p.node.contains(q.node)))
      .map(({ node: _node, ...p }) => p);
    return { docOverflow: Math.max(0, doc.documentElement.scrollWidth - vw), problems };
  };

  const load = async (host, path, w) => {
    const f = document.createElement('iframe');
    f.style.cssText = `width:${w}px;height:844px;border:0`;
    f.src = path;
    const loaded = new Promise((r) => f.addEventListener('load', r, { once: true }));
    host.append(f);
    await loaded;
    await wait(900);
    return f;
  };

  const clickIn = (doc, selector, text) => {
    const el = [...doc.querySelectorAll(selector)].find(
      (x) => !text || x.textContent.trim() === text,
    );
    el?.click();
    return !!el;
  };

  const sweep = async (host, widths) => {
    const probe = await load(host, '/', 820);
    const links = () => probe.contentDocument.querySelectorAll('nav[aria-label="Vue"] a');
    for (let i = 0; i < 20 && links().length < 4; i++) await wait(500);
    const routes = [...links()].map((a) => a.getAttribute('href'));
    probe.remove();
    if (routes.length !== 4) throw new Error(`expected 4 view links on /, found ${routes.length}`);
    routes.push('/focus');

    const findings = [];
    const states = new Set();
    let scans = 0;
    for (const w of widths) {
      for (const route of routes) {
        const f = await load(host, route, w);
        const doc = f.contentDocument;
        const check = (state) => {
          const s = scan(f.contentWindow);
          scans++;
          states.add(state.startsWith('/') ? state.split('/')[1] : state);
          if (s.problems.length || s.docOverflow > 0)
            findings.push({
              state,
              w,
              docOverflow: s.docOverflow,
              problems: s.problems.slice(0, 5),
            });
        };
        check(route);
        if (route.startsWith('/day/')) {
          if (clickIn(doc, 'button', '+ Ajouter un créneau')) {
            await wait(700);
            check('day:new-block');
            if (clickIn(doc, '[role=dialog] button', '+ Nouvelle matière')) {
              await wait(300);
              check('day:new-block+subject-form');
            }
            clickIn(doc, '[role=dialog] button', 'Annuler');
            await wait(500);
          }
          if (clickIn(doc, '.plan-item, .sched-block')) {
            await wait(700);
            check('day:edit-block');
            clickIn(doc, '[role=dialog] button', 'Annuler');
            await wait(400);
          }
          if (clickIn(doc, 'button', 'Décorer')) {
            await wait(500);
            check('day:decor-tray');
          }
        }
        f.remove();
      }
    }
    return { widths, scans, states: [...states], findings };
  };

  window.overflowSweep = (widths = WIDTHS) => {
    window.overflowSweepResult = null;
    document.querySelectorAll('[data-overflow-sweep]').forEach((n) => n.remove());
    const host = document.createElement('div');
    host.dataset.overflowSweep = '';
    host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden';
    document.body.append(host);
    sweep(host, widths)
      .then(
        (r) => (window.overflowSweepResult = r),
        (e) => (window.overflowSweepResult = { error: String(e) }),
      )
      .finally(() => host.remove());
    return 'started';
  };
}
