// Browser end-to-end test: 4 isolated browser contexts play a full game against a running server.
// Usage: npm run build && npm start   (in another shell)
//        BASE_URL=http://localhost:3000/ node test/e2e-browser.cjs [screenshot-dir]
// Requires Playwright with Chromium. Requests to Aztec's CDN are blocked to prove the app is self-contained.
const { chromium } = require('playwright');
const BASE = process.env.BASE_URL ?? 'http://localhost:3000/';
const SP = process.argv[2] ?? require('os').tmpdir();
(async () => {
  const browser = await chromium.launch();
  const mk = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
    await ctx.route(/aztec/, (r) => r.abort());
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
    page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text()); });
    return page;
  };
  const admin = await mk();
  await admin.goto(BASE);
  await admin.screenshot({ path: SP + '/01-home.png', fullPage: true });
  await admin.fill('textarea', 'Anna\nBen\nClara\nDavid');
  await admin.fill('textarea[placeholder^="Anna, Ben"]', 'Anna & Ben');
  await admin.fill('input[placeholder="z. B. 20 €"]', '25 €');
  await admin.click('text=Runde erstellen');
  await admin.waitForSelector('text=Einladungen verschicken');
  const [, gameId, , adminToken] = new URL(admin.url()).hash.replace('#/', '').split('/');
  console.log('game', gameId);
  const inv = await (await fetch(`${BASE}api/games/${gameId}/admin`, { headers: { 'x-admin-token': adminToken } })).json();
  await admin.waitForTimeout(500);
  await admin.screenshot({ path: SP + '/02-admin.png', fullPage: true });

  const players = [];
  for (const i of inv.invites) {
    const p = await mk();
    await p.goto(`${BASE}#/g/${gameId}/join/${i.token}`);
    await p.click('button:has-text("Beitreten")');
    await p.waitForSelector('text=Warten auf die anderen', { timeout: 60000 });
    players.push({ name: i.name, page: p });
  }
  await players[0].page.screenshot({ path: SP + '/03-waiting.png', fullPage: true });
  await admin.click('text=Anmeldung schließen');
  await admin.waitForSelector('text=Das Spiel läuft');

  let round = 0;
  for (;;) {
    for (const p of players) {
      await p.page.reload();
      const btn = p.page.locator('button:has-text("Los anonym einwerfen")');
      await btn.waitFor({ timeout: 60000 });
      const t = Date.now();
      await btn.click();
      await p.page.waitForSelector('text=liegt anonym im Hut', { timeout: 120000 });
      console.log(p.name, 'sent in', Date.now() - t, 'ms');
    }
    await players[0].page.screenshot({ path: SP + '/04-sent.png', fullPage: true });
    let restarted = false;
    for (const p of players) {
      await p.page.reload();
      const form = p.page.locator('text=Schritt 3: Ein Los ziehen');
      await form.waitFor({ timeout: 60000 });
      if (p === players[0] && round === 0) await p.page.screenshot({ path: SP + '/05-draw.png', fullPage: true });
      await p.page.fill('textarea[placeholder^="Max"]', `${p.name} Weg 1\n1000 Stadt`);
      await p.page.fill('textarea[placeholder^="Ich mag"]', `${p.name} mag Tee`);
      await p.page.click('button:has-text("Los ziehen")');
      const res = await Promise.race([
        p.page.waitForSelector('text=Gezogen!', { timeout: 120000 }).then(() => 'drawn'),
        p.page.waitForSelector('text=neu gestartet –', { timeout: 120000 }).then(() => 'restarted'),
      ]);
      console.log(p.name, res);
      if (res === 'restarted') { restarted = true; round++; break; }
    }
    if (!restarted) break;
  }
  const partner = { Anna: 'Ben', Ben: 'Anna' };
  for (const p of players) {
    await p.page.reload();
    await p.page.waitForSelector('text=Dein Wichtelkind', { timeout: 60000 });
    await p.page.waitForTimeout(1500);
    const big = await p.page.locator('.big').textContent();
    const addr = await p.page.locator('.addr').textContent();
    console.log(`${p.name} -> ${big} | ${addr.replace(/\n/g, ' / ')}`);
    if (big === p.name || partner[p.name] === big) throw new Error(`invalid assignment ${p.name} -> ${big}`);
  }
  console.log('restarts:', round);
  await players[1].page.screenshot({ path: SP + '/06-result.png', fullPage: true });
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mp = await mobile.newPage();
  await mp.goto(BASE);
  await mp.screenshot({ path: SP + '/07-mobile.png', fullPage: true });
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
