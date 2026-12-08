// ScoutAgent demo-video capture v2: drives the REAL app locally.
// The app boots straight into an investigation on load (app.js clicks Run
// itself); we suppress exactly that first programmatic click so we can film
// a clean setup, then click Run ourselves and poll the trace DOM to grab
// deterministic progression frames (resolved-step counts 0/3/6 -> complete).
const puppeteer = require('/home/hatch/workspace/poolproof/tools/shots/node_modules/puppeteer');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(__dirname, 'shots');
const URL = 'http://127.0.0.1:8910/index.html';
const snap = JSON.parse(fs.readFileSync('/home/hatch/workspace/scoutagent/data/snapshot.json', 'utf8'));
const addrOf = (name) => snap.pools.find((p) => p.name === name).address;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 300)); });

  // Suppress the app's boot-time runBtn.click() (capture phase, once).
  await page.evaluateOnNewDocument(() => {
    window.__suppressBootRun = true;
    document.addEventListener('click', (e) => {
      if (window.__suppressBootRun && e.target && e.target.id === 'runBtn') {
        window.__suppressBootRun = false;
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    }, true);
  });

  await page.goto(URL, { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll('#poolSelect option').length >= 7, { timeout: 30000 });
  await sleep(600);
  const status0 = await page.evaluate(() => document.getElementById('statusLine').textContent);
  console.log('setup status:', status0);
  const shot = async (n) => { await page.screenshot({ path: path.join(OUT, n) }); console.log('shot', n); };

  // 1 — clean case setup (no investigation yet)
  await shot('01-setup.png');

  const resolved = () => page.evaluate(
    () => document.querySelectorAll('#trace .trace-step:not(.status-running)').length);
  const traceKids = () => page.evaluate(() => document.getElementById('trace').children.length);

  async function waitFor(fn, timeout = 20000, step = 120) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { if (await fn()) return true; await sleep(step); }
    return false;
  }

  // 2..4 — SOL/USDC investigation progression
  await page.click('#runBtn');
  // early: evidence lines in, first card(s) examining
  await waitFor(async () => (await traceKids()) >= 5);
  await shot('02-trace-early.png');
  // mid: >=3 checks resolved
  await waitFor(async () => (await resolved()) >= 3);
  await shot('03-trace-mid.png');
  // late: >=6 checks resolved
  await waitFor(async () => (await resolved()) >= 6);
  await shot('04-trace-late.png');

  await page.waitForFunction(
    () => document.getElementById('statusLine').textContent.startsWith('Investigation complete'),
    { timeout: 30000 });
  console.log('SOL status:', await page.evaluate(() => document.getElementById('statusLine').textContent));
  await sleep(1200); // verdict smooth-scroll settles
  await shot('05-verdict-sol.png');

  // 5 — LAURA red-flag investigation
  await page.evaluate((a) => {
    const sel = document.getElementById('poolSelect');
    sel.value = a;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    window.scrollTo(0, 0);
  }, addrOf('LAURA / SOL'));
  await sleep(300);
  await page.click('#runBtn');
  await page.waitForFunction(
    () => document.getElementById('statusLine').textContent.startsWith('Investigation complete'),
    { timeout: 30000 });
  console.log('LAURA status:', await page.evaluate(() => document.getElementById('statusLine').textContent));
  await sleep(1200);
  await shot('06-verdict-laura.png');

  // 6 — live mode + settings (own CoinGecko key)
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(300);
  await page.click('#modeLive');
  await sleep(300);
  await page.click('#settingsBtn');
  await page.waitForFunction(() => !document.getElementById('settingsModal').hidden, { timeout: 10000 });
  await sleep(600);
  await shot('07-settings-live.png');

  await browser.close();
  console.log('ALL DONE');
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
