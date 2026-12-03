// Browser end-to-end test against a running server.
// Usage: npm run build && npm start   (in another shell)
//        BASE_URL=http://localhost:3000/ node test/e2e-browser.cjs [screenshot-dir]
const { chromium } = require('playwright');
const BASE = process.env.BASE_URL ?? 'http://localhost:3000/';
const SP = process.argv[2] ?? require('os').tmpdir();
(async () => {
  const browser = await chromium.launch();
  const mk = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
    return page;
  };
  const admin = await mk();
  await admin.goto(BASE);
  await admin.fill('textarea', 'Anna\nBen\nClara\nDavid');
  await admin.fill('textarea[placeholder^="Anna & Ben"]', 'Anna & Ben');
  await admin.fill('input[placeholder="z. B. 20 €"]', '25 €');
  await admin.fill('input[placeholder="Bescherung am 15. Dezember"]', 'Bescherung am 15. Dezember');
  await admin.screenshot({ path: SP + '/01-home.png', fullPage: true });
  await admin.click('text=Auslosen');
  await admin.waitForSelector('text=Links verschicken');
  const [, gameId, , adminToken] = new URL(admin.url()).hash.replace('#/', '').split('/');
  await admin.screenshot({ path: SP + '/02-admin.png', fullPage: true });
  const view = await (await fetch(`${BASE}api/games/${gameId}/admin`, { headers: { 'x-admin-token': adminToken } })).json();

  const result = {};
  for (const p of view.people) {
    const page = await mk();
    await page.goto(`${BASE}#/g/${gameId}/p/${p.token}`);
    await page.waitForSelector('button:has-text("Aufdecken")');
    if (p.name === 'Anna') await page.screenshot({ path: SP + '/03-person.png', fullPage: true });
    await page.click('button:has-text("Aufdecken")');
    await page.waitForSelector('text=Du beschenkst');
    if (p.name === 'Anna') await page.screenshot({ path: SP + '/04-revealed.png', fullPage: true });
    result[p.name] = await page.locator('.big').textContent();
    console.log(`${p.name} -> ${result[p.name]}`);
  }
  const partner = { Anna: 'Ben', Ben: 'Anna' };
  for (const [g, r] of Object.entries(result)) if (g === r || partner[g] === r) throw new Error(`invalid ${g} -> ${r}`);
  if (new Set(Object.values(result)).size !== 4) throw new Error('not a permutation');
  await admin.waitForSelector('text=(4/4 haben nachgeschaut)', { timeout: 15000 });
  await admin.screenshot({ path: SP + '/05-admin-done.png', fullPage: true });
  console.log('OK');
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
