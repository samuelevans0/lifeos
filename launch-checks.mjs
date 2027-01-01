// Project checks for `launch-check` (run by `ship` and the nightly monitor).
// Production: signed-out checks only; nothing here writes to Samuel's data.
// Preview (*.samuelos.pages.dev) and local runs: preview deployments are bound
// to the throwaway `samuelos-preview` D1, so they also sign in and add a task
// on one device and read it back on a second. The preview vault password is
// in ~/.config/samuelos/preview-password on the dispatcher VM.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PREVIEW_PASSWORD_FILE = join(homedir(), '.config/samuelos/preview-password');

async function signIn(page, password) {
  const heading = page.locator('.auth-panel h1, h1').first();
  await page.locator('form.auth-form').waitFor({ timeout: 20000 });
  const firstRun = (await heading.textContent())?.includes('First run');
  await page.locator('#auth-password').fill(password);
  if (firstRun) await page.locator('#auth-confirm').fill(password);
  await page.locator('.auth-submit').click();
  await page.locator('.card').first().waitFor({ timeout: 30000 });
}

export default async ({ page, context, url, view, fail, warn }) => {
  const { origin, hostname } = new URL(url);
  const preview = /\.samuelos\.pages\.dev$/.test(hostname) || hostname === 'localhost' || hostname === '127.0.0.1';
  const get = (path, opts = {}) => context.request.fetch(origin + path, { timeout: 20000, maxRedirects: 0, ...opts });

  // A signed-out device gets the password form, and nothing else.
  await page.goto(url, { waitUntil: 'load' });
  if (!(await page.locator('form.auth-form').waitFor({ timeout: 20000 }).then(() => true, () => false))) {
    fail('no sign-in form for a signed-out device');
    return;
  }
  if (view === 'phone') {
    const size = await page.locator('#auth-password').evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    if (size < 16) fail(`password field is ${size}px, so iPhone zooms the page on focus`);
  }

  // Frame protection and HTTPS pinning (a meta CSP cannot carry frame-ancestors).
  // Deployed hosts only: `wrangler pages dev` serves index.html without the worker.
  if (origin.startsWith('https:')) {
    const h = (await get('/')).headers();
    if (h['x-frame-options'] !== 'DENY') fail(`app shell X-Frame-Options is ${h['x-frame-options'] || 'missing'}`);
    if (!/frame-ancestors 'none'/.test(h['content-security-policy'] || '')) fail('app shell has no frame-ancestors header');
    if (!/max-age=\d{7,}/.test(h['strict-transport-security'] || '')) fail('no HSTS header');
    if (!/noindex/.test(h['x-robots-tag'] || '')) fail('app shell is not noindex');
  }

  // Data stays behind the session and the origin gate.
  const sync = await get('/api/sync?since=0');
  if (sync.status() !== 401) fail(`GET /api/sync without a session answered ${sync.status()}, not 401`);
  const forged = await get('/api/sync', { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, data: '{}' });
  if (forged.status() !== 403) fail(`cross-origin POST /api/sync answered ${forged.status()}, not 403`);

  // The Apple Pay endpoint takes no session, only its key; making a key needs one.
  const tap = await get('/api/wallet', { method: 'POST', data: JSON.stringify({ key: 'wrong', amount: '$1', merchant: 'launch-check', card: 'launch-check' }) });
  if (tap.status() !== 401) fail(`POST /api/wallet with a wrong key answered ${tap.status()}, not 401`);

  // Installable PWA: manifest and its icons load.
  const manifest = await get('/manifest.webmanifest');
  if (!manifest.ok()) fail(`manifest answered ${manifest.status()}`);
  else {
    const m = await manifest.json().catch(() => null);
    if (!m?.icons?.length) fail('manifest has no icons');
    for (const icon of m?.icons || []) {
      const r = await get(new URL(icon.src, origin + '/').pathname);
      if (!r.ok()) fail(`manifest icon ${icon.src} answered ${r.status()}`);
    }
  }

  // The minute tick (reminders, debrief, scheduled mail) is alive.
  const health = await get('/api/health');
  const body = await health.json().catch(() => null);
  if (!health.ok() || !body?.ok) fail(`/api/health answered ${health.status()}`);
  else if (!preview) {
    const age = (Date.now() - (body.lastTickAt || 0)) / 60000;
    if (!(age < 10)) fail(`cron tick last ran ${body.lastTickAt ? Math.round(age) + ' minutes ago' : 'never'}`);
    // A push-service hiccup should not roll back a deploy; the monitor alerts on it.
    if (body.deliveredOk === false) warn(`delivery problems: ${(body.problems || []).join('; ')}`);
  }

  if (!preview) return;

  // Preview only, on the throwaway database: sign in, add a task, and read it
  // back on a second device. One device per view keeps the run short.
  let password;
  try { password = readFileSync(PREVIEW_PASSWORD_FILE, 'utf8').trim(); }
  catch { fail(`cannot run the signed-in flow: ${PREVIEW_PASSWORD_FILE} is missing`); return; }
  await signIn(page, password).catch((e) => fail(`sign-in failed (${e.message.split('\n')[0]})`));
  if (!(await page.locator('.card').count())) return;
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 1) fail(`signed-in home scrolls sideways (${overflow}px too wide)`);
  // Habits is the other daily card: it must mount, not show its error line.
  const habits = page.locator('[data-card="habits"]');
  if (!(await habits.count())) fail('signed-in home has no Habits card');
  else if (await habits.locator('.habits-error').count()) fail('the Habits card shows an error');
  if (view === 'desktop' && await habits.count()) {
    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 1240, height: 632 });
    try {
      const fits = await habits.evaluate((card) => {
        const body = card.querySelector('.card-body');
        const fixture = document.createElement('div');
        fixture.className = 'habits';
        fixture.innerHTML = '<div class="habits-ring"></div><ul class="habits-list">' +
          '<li class="habit-row"><span class="habit-info">Movement<br>1 day streak</span></li>'.repeat(8) +
          '</ul>';
        body.append(fixture);
        const existing = [...body.children].filter((child) => child !== fixture);
        existing.forEach((child) => { child.style.display = 'none'; });
        try {
          return fixture.getBoundingClientRect().bottom <= innerHeight &&
            getComputedStyle(body).overflowY === 'visible' &&
            getComputedStyle(document.querySelector('[data-card="todo"] .card-body')).overflowY === 'auto';
        } finally {
          fixture.remove();
          existing.forEach((child) => child.style.removeProperty('display'));
        }
      });
      if (!fits) fail('eight habits do not fit on the laptop without an internal scrollbar');
    } finally {
      await page.setViewportSize(viewport);
    }
  }
  // A habit of several counts is created, counted and finished, and its tile
  // survives each click: a rebuilt tile replays its hover animation (2027-01-01).
  const multi = `launch-check ${view} ${Date.now()}`;
  try {
    await habits.locator('.habits-add-toggle').click();
    const form = habits.locator('form').last();
    await form.locator('input[type=text]').first().fill(multi);
    await form.locator('select').selectOption('multi');
    await form.locator('.habit-parts-name').nth(0).fill('3x3');
    await form.locator('.habit-parts-goal').nth(0).fill('50');
    await form.locator('.habit-parts-step').nth(0).fill('0.5');
    await form.locator('.habit-parts-name').nth(1).fill('4x4');
    await form.locator('button[type=submit]').click();
    const tile = habits.locator('.habit-row-multi').filter({ hasText: multi });
    await tile.waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    const first = await tile.elementHandle();
    if (await tile.evaluate((e) => e.offsetWidth > e.parentElement.clientWidth * 0.75)) fail('a multi-habit takes the whole row instead of one tile');
    await tile.locator('.habit-part-count').fill('49.5');
    await tile.locator('.habit-part-count').press('Enter');
    const line = await tile.locator('.habit-part').first().evaluate((e) => [...e.children].map((c) => c.textContent[0]).join(''));
    if (line !== '−3+') fail('a multi-habit line is not minus, name, plus');
    await tile.getByRole('button', { name: 'Increase 3x3' }).click();
    if (await tile.locator('.habit-part-count').inputValue() !== '50') fail('+ did not add the chosen amount');
    await tile.locator('input.check').click();
    await habits.locator('.habit-row-done').filter({ hasText: multi }).waitFor({ timeout: 10000 });
    if (!(await first.evaluate((e) => e.isConnected))) fail('a habit click rebuilt its tile, so its animation plays twice');
  } catch (e) { fail(`a habit with several counts did not work (${e.message.split('\n')[0]})`); }
  // One task list, under Habits on every width (2026-12-15).
  const order = await page.evaluate(() => [...document.querySelectorAll('.card[data-card]')]
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top || a.getBoundingClientRect().left - b.getBoundingClientRect().left)
    .map((c) => c.dataset.card).join(','));
  if (order !== 'habits,todo') fail(`home cards are ${order}, expected habits,todo`);
  const tabs = await page.locator(".dock .tile").evaluateAll(nodes => nodes.map(n => n.dataset.app));
  if (tabs.join(",") !== "home,learn,mail,gym,finances") fail("Unexpected app destinations: " + tabs.join(","));
  // Preview only. All of these checks leave the vault untouched.
  await page.locator('.tile[data-app="learn"]').click();
  await page.locator('.ln-paths a[href="#/learn/coding"]').click();
  await page.locator('[data-course="gh-intro-github"] [data-lesson="create-a-branch"]').waitFor();
  if (await page.locator(".ln-paths a").count() !== 5) fail("Missing Learn path");
  if (view === "phone") {
    const covered = await page.evaluate(() => document.elementFromPoint(2, innerHeight - 4)?.closest(".learn-panel") != null);
    if (!covered) fail("Home is visible below Learn");
    const home = page.locator('.tile[data-app="home"]');
    await home.press("Alt+ArrowRight");
    if (await home.evaluate(el => el.previousElementSibling?.dataset.app) !== "learn") fail("Home did not move in the phone dock");
    await home.press("Alt+ArrowLeft");
    if (await home.evaluate(el => el.previousElementSibling !== null)) fail("Home did not return to the first position");
  }
  await page.locator('.ln-header a[href="#/learn/trophies"]').click();
  await page.locator('.ln-proof').first().waitFor();
  await page.locator('.tile[data-app="home"]').click();
  for (const [parent, child] of [["finances", "wishlist"], ["mail", "tempmail"]]) {
    await page.locator(`.tile[data-app="${parent}"]`).click();
    if (child === "tempmail") {
      const nav = page.locator(".ml-mobile-nav");
      if (view === "phone") await nav.click();
      if (await page.locator(".ml-connected-tabs").count()) fail("All inboxes has folder tabs");
      const personal = page.locator(".ml-account-row").filter({ hasText: "Personal" }).first();
      const folders = page.getByRole("button", { name: /^Personal folders/ });
      await personal.click();
      await page.locator('.ml-connected-tabs [aria-current="page"]').filter({ hasText: "Inbox" }).waitFor();
      if (view === "phone") await nav.click();
      await folders.click();
      const sent = page.locator(".ml-account-folders").first().getByRole("button", { name: "Sent", exact: true });
      await sent.click();
      await page.locator('.ml-connected-tabs [aria-current="page"]').filter({ hasText: "Sent" }).waitFor();
      if (view === "phone") await nav.click();
      await folders.click();
      await sent.waitFor({ state: "hidden" });
      await page.locator(".ml-address-new").click();
      await page.locator(".tm-dialog").getByText("Cancel", { exact: true }).click();
      if (view === "phone") await nav.click();
      await page.locator('a[href="#/settings/mail"]').click();
      await page.getByText("Temporary addresses", { exact: true }).first().waitFor();
      await page.locator('[data-section="notifications"]:not([open]) > summary').click();
      for (const name of ["Email push notifications", "Unread email badge", "To-do push notifications"]) {
        await page.getByRole("checkbox", { name, exact: true, disabled: false }).waitFor();
      }
      if (!(await page.locator(".grid").evaluate(grid => grid.inert))) fail("Home controls reachable behind Mail settings");
      await page.locator('.settings-head a[href="#/mail"]').click();
      await page.locator('.tile[data-app="home"]').click();
      continue;
    }
    await page.locator(`header a[href="#/${child}"], .ml-head a[href="#/${child}"]`).first().click();
    await page.locator(`a[href="#/settings/${child}"]`).click();
    await page.locator(".settings-head").waitFor();
    if (!(await page.locator(".grid").evaluate(grid => grid.inert))) fail("Home controls reachable behind settings");
    if (child === "wishlist") {
      await page.getByRole("checkbox", { name: "Show bought items" }).waitFor();
      if (await page.locator('[data-section="apple-pay"]').count()) fail("Wallet controls appeared in Wishlist");
    }
    await page.locator(`.settings-head a[href="#/${child}"]`).click();
    await page.locator(`a[href="#/${parent}"]`).first().click();
    await page.locator(`a[href="#/settings/${parent}"]`).click();
    await page.locator(`.settings-head a[href="#/${parent}"]`).click();
    await page.locator('.tile[data-app="home"]').click();
  }

  // Each dock label stays inside its own tile on a phone.
  const spill = await page.evaluate(() => [...document.querySelectorAll('.tile-label')]
    .filter((l) => l.scrollWidth > l.closest('.tile').clientWidth + 1).map((l) => l.textContent));
  if (spill.length) fail(`dock labels wider than their tiles: ${spill.join(', ')}`);

  // Every app opens, and nothing runs off the right edge, at normal and 200% text.
  for (const size of ['', '200%']) {
    await page.evaluate((v) => { document.documentElement.style.fontSize = v; }, size);
    for (const app of ['mail', 'tempmail', 'gym', 'wishlist', 'finances', 'settings', '']) {
      if (app === "tempmail") {
        const nav = page.locator(".ml-mobile-nav");
        if (view === "phone") await nav.click();
        await page.locator(".ml-address-new").click();
        await page.locator(".tm-dialog").waitFor();
      } else {
        await page.evaluate((v) => { location.hash = `#/${v}`; }, app);
      }
      await page.waitForTimeout(700);
      const wide = await page.evaluate(() => {
        const edge = document.documentElement.clientWidth + 1;
        return [...document.querySelectorAll('body *')]
          .filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > edge && !e.closest('svg') && e.checkVisibility({ visibilityProperty: true }); })
          .slice(0, 3).map((e) => e.className || e.tagName);
      });
      if (wide.length) fail(`${app || 'home'}${size && ` at ${size} text`} runs off the right edge: ${wide.join(', ')}`);
      if (app && !(await page.evaluate(() => [...document.querySelectorAll('[class$="-overlay"]')].some((e) => e.checkVisibility())))) fail(`${app} did not open`);
    }
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });

  // Kept until here so the 200% text pass measures it too. Archiving asks twice.
  try {
    const tile = habits.locator('.habit-row-multi').filter({ hasText: multi });
    await tile.getByRole('button', { name: `Actions for ${multi}` }).click();
    await page.getByRole('button', { name: `Archive ${multi}` }).click();
    await page.getByRole('button', { name: `Confirm archiving ${multi}` }).click();
    await tile.waitFor({ state: 'detached', timeout: 10000 });
  } catch (e) { fail(`could not archive a habit (${e.message.split('\n')[0]})`); }
  if (view !== 'desktop') return;

  // An Apple Pay purchase, sent twice at once, shows up once in Finances.
  try {
    const shop = `launch-check ${Date.now()}`;
    const api = (method, path, data) => page.request.fetch(origin + path, { method, headers: { origin, 'content-type': 'application/json' }, data });
    const { key } = await (await api('POST', '/api/wallet/key', '{}')).json();
    const body = JSON.stringify({ key, amount: '$4.10', merchant: shop, card: shop });
    const sent = await Promise.all([0, 1].map(() => get('/api/wallet', { method: 'POST', data: body })));
    if (sent.some((r) => !r.ok())) throw new Error(`answered ${sent.map((r) => r.status())}`);
    const { rows } = await (await api('GET', `/api/sync?since=${Date.now() - 60000}&limit=500`)).json();
    const recent = rows.filter((r) => !r.deleted && r.body.includes(shop));
    if (recent.filter((r) => r.type === 'wallet_tap').length !== 1) fail(`one Apple Pay purchase sent twice was stored ${recent.length} times`);
    await page.reload({ waitUntil: 'load' });
    await page.locator('.card').first().waitFor({ timeout: 20000 });
    await page.evaluate(() => { location.hash = '#/finances'; });
    await page.locator('.finance-wallet-taps').getByText(shop).first().waitFor({ timeout: 20000 });
    await api('DELETE', '/api/wallet/key');
    const off = await get('/api/wallet', { method: 'POST', data: body });
    if (off.status() !== 401) fail(`a disconnected Apple Pay key still answered ${off.status()}`);
    if (recent.length) await api('POST', '/api/sync', JSON.stringify({ rows: recent.map((r) => ({ id: r.id, type: r.type, body: '{}', updated_at: Date.now() + 1000, device_id: 'launch-check', deleted: 1 })) }));
    await page.evaluate(() => { location.hash = '#/'; });
  } catch (e) { fail(`Apple Pay purchase did not reach Finances (${e.message.split('\n')[0]})`); }

  const started = Date.now();
  const title = `launch-check ${new Date(started).toISOString()}`;
  try {
    const add = page.locator('[data-card="todo"] .todo-add');
    await add.locator('.tasks-add-input').fill(title);
    const pushed = page.waitForResponse((r) => r.url().includes('/api/sync') && r.request().method() === 'POST' && r.ok(), { timeout: 20000 });
    await add.locator('.tasks-add-submit').click();
    await page.getByText(title).first().waitFor({ state: 'attached', timeout: 10000 });
    await pushed;
  } catch (e) { fail(`adding a task failed (${e.message.split('\n')[0]})`); return; }

  // A due recurring task starts on top, and a to-do dragged above it stays there (2026-12-29).
  const recurring = { id: crypto.randomUUID(), type: 'reminder', device_id: 'launch-check' };
  const saveRecurring = async (row) => {
    const res = await page.request.post(`${origin}/api/sync`, { headers: { origin, 'content-type': 'application/json' }, data: { rows: [{ ...recurring, updated_at: Date.now(), ...row }] } });
    if (!res.ok()) throw new Error(`sync answered ${res.status()}`);
  };
  try {
    // The Apple Pay cleanup above is stamped 1 s ahead, and sync only pulls rows newer than the last it saw.
    await page.waitForTimeout(1500);
    const due = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
    await saveRecurring({ deleted: 0, body: JSON.stringify({ title: 'launch-check recurring', notes: '', due, at: null, repeat: { kind: 'days', n: 1, anchor: 'date' }, alerts: [], completedAt: null, createdAt: Date.now() }) });
    const repeats = page.locator(`.todo-rows > [data-id="${recurring.id}"]`);
    const todo = page.locator('.todo-rows > .todo-row', { hasText: title });
    const above = async () => (await todo.boundingBox()).y < (await repeats.boundingBox()).y;
    await page.reload({ waitUntil: 'load' });
    await repeats.waitFor({ timeout: 20000 });
    await todo.waitFor({ timeout: 20000 });
    if (await above()) fail('a new recurring task did not start above the to-dos');
    await todo.scrollIntoViewIfNeeded();
    const grab = await todo.locator('.todo-title').boundingBox();
    await page.mouse.move(grab.x + 20, grab.y + grab.height / 2);
    await page.mouse.down();
    await page.mouse.move(grab.x + 20, grab.y + grab.height / 2 - 8, { steps: 3 });
    // The list scrolls while the pointer waits near its top edge.
    for (let i = 0; i < 40 && !(await above()); i += 1) {
      const top = await repeats.boundingBox();
      await page.mouse.move(grab.x + 20, Math.max(top.y + 2, 20), { steps: 4 });
      await page.waitForTimeout(100);
    }
    const saved = page.waitForResponse((r) => r.url().includes('/api/sync') && r.request().method() === 'POST' && r.ok(), { timeout: 20000 });
    await page.mouse.up();
    await saved;
    await page.waitForTimeout(500);
    if (!(await above())) fail('a to-do dragged above a recurring task went back below it');
    await page.reload({ waitUntil: 'load' });
    await repeats.waitFor({ timeout: 20000 });
    await todo.waitFor({ timeout: 20000 });
    if (!(await above())) fail('a to-do dragged above a recurring task did not stay there after a reload');
  } catch (e) { fail(`dragging a to-do above a recurring task failed (${e.message.split('\n')[0]})`); }
  finally { await saveRecurring({ deleted: 1, body: '{}', updated_at: Date.now() + 1000 }).catch((e) => fail(`could not remove the check's recurring task (${e.message})`)); }

  const second = await context.browser().newContext({ viewport: { width: 390, height: 844 } });
  try {
    const p2 = await second.newPage();
    await p2.goto(url, { waitUntil: 'load' });
    await signIn(p2, password);
    await p2.getByText(title).first().waitFor({ state: 'attached', timeout: 20000 });

    // Left open overnight, then picked up again: the date, habits and due tasks are today's.
    const p3 = await second.newPage();
    await p3.clock.install({ time: new Date() });
    await p3.goto(url, { waitUntil: 'load' });
    await p3.locator('.card').first().waitFor({ timeout: 20000 });
    const day = p3.locator('.greeting-date');
    const before = await day.textContent();
    await p3.locator('.todo-rows').waitFor({ state: 'attached', timeout: 20000 });
    await p3.evaluate(() => { window.__old = document.querySelector('.todo-rows'); });
    await p3.clock.fastForward(24 * 60 * 60 * 1000);
    await p3.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p3.waitForTimeout(1500);
    if ((await day.textContent()) === before) fail('the app left open overnight still shows yesterday');
    if (await p3.evaluate(() => window.__old.isConnected)) fail('the app left open overnight did not redraw its tasks');
  } catch (e) { fail(`task added on one device did not reach a second (${e.message.split('\n')[0]})`); }
  finally { await second.close(); }

  // Tasks have no delete in the app, so tombstone the check's task through
  // the sync API to leave the preview database as it was.
  try {
    const pull = await page.request.get(`${origin}/api/sync?since=${started - 60000}&limit=500`);
    const rows = (await pull.json()).rows || [];
    const mine = rows.filter((r) => !r.deleted && r.type === 'task' && r.body.includes(title));
    if (!mine.length) throw new Error('task not found');
    const res = await page.request.post(`${origin}/api/sync`, {
      headers: { origin, 'content-type': 'application/json' },
      data: { rows: mine.map((r) => ({ id: r.id, type: r.type, body: '{}', updated_at: Date.now(), device_id: 'launch-check', deleted: 1 })) },
    });
    if (!res.ok()) throw new Error(`sync answered ${res.status()}`);
  } catch (e) { fail(`could not remove the check's task (${e.message.split('\n')[0]})`); }
};
