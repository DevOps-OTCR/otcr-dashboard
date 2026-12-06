const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { buildBundle, document } = require('./navigation-browser/bundle.cjs');
let browser, bundle;
before(async () => {
  bundle = await buildBundle({ realMsal: true, outputName: 'auth-browser', entry: path.join(__dirname, 'auth-browser/entry.tsx') });
  browser = await chromium.launch({ headless: true,
    ...(process.env.NAVIGATION_BROWSER_CHANNEL ? { channel: process.env.NAVIGATION_BROWSER_CHANNEL } : {}) });
});
after(() => browser?.close());

async function setup(t, slowCacheOperations = false) {
  const context = await browser.newContext();
  t.after(() => context.close());
  if (slowCacheOperations) await context.addInitScript(() => {
    // Slow real cache work while preserving MSAL's broadcast delivery order.
    for (const method of ['encrypt', 'decrypt']) {
      const operation = SubtleCrypto.prototype[method];
      SubtleCrypto.prototype[method] = async function (...args) {
        await new Promise(resolve => setTimeout(resolve, 50));
        return operation.apply(this, args);
      };
    }
  });
  const externalRequests = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://session.test') {
      externalRequests.push(url.origin + url.pathname);
      return route.abort();
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ role: 'PM' }) });
    return route.fulfill({ contentType: url.pathname === '/bundle.js' ? 'text/javascript' : 'text/html',
      body: url.pathname === '/bundle.js' ? bundle : document });
  });
  const page = async (route = '/sign-in', { clock = false } = {}) => {
    const result = await context.newPage();
    // CPU_THROTTLE=8 reproduces the slower CI runner locally.
    if (process.env.CPU_THROTTLE) await (await context.newCDPSession(result)).send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.CPU_THROTTLE) });
    if (clock) await result.clock.install();
    result.setDefaultTimeout(10000);
    const errors = [];
    result.on('pageerror', error => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, []));
    await result.goto('https://session.test' + route);
    await result.waitForFunction(() => window.authTest);
    return result;
  };
  const first = await page();
  await first.getByRole('button', { name: 'Sign in with Microsoft' }).click();
  await first.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
  t.after(() => assert.deepEqual(externalRequests, []));
  return { first, page };
}

test('real MSAL cache restores the same account in fresh root/direct-link tabs and on refresh', async t => {
  const { page } = await setup(t);
  for (const route of ['/', '/deliverables']) {
    const other = await page(route);
    await other.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
    assert.equal(await other.getByTestId('account').textContent(), 'pm@example.test');
    assert.equal(await other.evaluate(() => window.authTest.interactiveLogins()), 0);
    await other.reload();
    await other.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
    assert.equal(await other.getByTestId('account').textContent(), 'pm@example.test');
  }
});

test('explicit CMS sign-out propagates, remains signed out after refresh, and allows explicit sign-in again', async t => {
  const { first, page } = await setup(t, true);
  const second = await page('/deliverables');
  await second.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
  await first.getByRole('button', { name: 'Sign Out' }).click();
  for (const current of [first, second, await page('/deliverables')]) {
    await current.getByRole('heading', { name: 'CMS sign-in' }).waitFor();
    await current.reload();
    await current.getByRole('heading', { name: 'CMS sign-in' }).waitFor();
    assert.equal(await current.evaluate(() => window.authTest.authHeader()), null);
  }
  await second.getByRole('button', { name: 'Sign in with Microsoft' }).click();
  await first.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
  await second.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
});

test('a late token response in another tab cannot restore the signed-out session', async t => {
  const { first, page } = await setup(t);
  const second = await page('/deliverables');
  await second.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
  await second.evaluate(() => window.authTest.holdToken());
  await second.waitForFunction(() => window.authTest.tokenIsPending());
  await first.getByRole('button', { name: 'Sign Out' }).click();
  await second.getByRole('heading', { name: 'CMS sign-in' }).waitFor();
  assert.equal(await second.evaluate(() => window.authTest.finishToken()), 'AbortError');
  const third = await page('/deliverables');
  await third.getByRole('heading', { name: 'CMS sign-in' }).waitFor();
  assert.deepEqual(await third.evaluate(() => window.authTest.accounts()), []);
});

test('a shared sign-in restores a signed-out tab before its storage notification arrives', async t => {
  const { first, page } = await setup(t);
  const second = await page('/deliverables');
  await second.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
  await first.getByRole('button', { name: 'Sign Out' }).click();
  for (const current of [first, second]) {
    await current.getByRole('heading', { name: 'CMS sign-in' }).waitFor();
    await current.reload();
    await current.getByRole('heading', { name: 'CMS sign-in' }).waitFor();
  }
  // These notifications use independent browser task queues. Hold storage so
  // the sign-in broadcast reaches the tab before its storage handler runs.
  await first.evaluate(() => window.authTest.holdSessionNotifications());
  await second.evaluate(() => window.authTest.seed('pm@example.test', true));
  await first.waitForFunction(() => window.authTest.pendingSessionNotifications() > 0);
  // Storage and BroadcastChannel are independent across renderer processes. Deliver the
  // notice after the marker is visible but while the provider's storage handler is held.
  await second.evaluate(() => window.authTest.broadcastPendingSignIn());
  await first.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
  await first.evaluate(() => window.authTest.releaseSessionNotifications());
  for (const current of [first, second]) {
    await current.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
    await current.waitForFunction(() => window.authTest.authHeader() === 'Bearer synthetic-token-for-pm@example.test');
  }
});

test('an open tab imports the new account when only the storage notification arrives', async t => {
  const { first, page } = await setup(t, true);
  const second = await page('/deliverables');
  await second.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
  await first.evaluate(() => window.authTest.seed('consultant@example.test', true));
  await second.waitForFunction(() => window.authTest.authHeader() === 'Bearer synthetic-token-for-consultant@example.test');
  assert.equal(await second.getByTestId('account').textContent(), 'consultant@example.test');
  assert.equal(await second.evaluate(() => window.authTest.interactiveLogins()), 0);
});

test('protected links wait for SDK initialization instead of redirecting early', async t => {
  const { page } = await setup(t);
  const slow = await page('/deliverables?slow');
  assert.equal(new URL(slow.url()).pathname, '/deliverables');
  await slow.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
  assert.equal(new URL(slow.url()).pathname, '/deliverables');
});

test('a newly selected account replaces the previous account across tabs', async t => {
  const { first, page } = await setup(t, true);
  const second = await page('/deliverables');
  await second.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
  await first.evaluate(() => window.authTest.seed('consultant@example.test'));
  for (const current of [first, second, await page('/deliverables')]) {
    await current.waitForFunction(() => document.querySelector('[data-testid="account"]')?.textContent === 'consultant@example.test');
    await current.waitForFunction(() => window.authTest.authHeader() === 'Bearer synthetic-token-for-consultant@example.test');
  }
});

test('first sign-in through the real MSAL redirect reaches the CMS', async t => {
  const context = await browser.newContext();
  t.after(() => context.close());
  const tenant = '00000000-0000-4000-8000-000000000002', clientId = '00000000-0000-4000-8000-000000000001';
  const encode = object => Buffer.from(JSON.stringify(object)).toString('base64url');
  const clientInfo = encode({ uid: 'new-user', utid: tenant });
  let nonce = '';
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/oauth2/v2.0/authorize')) {
      nonce = url.searchParams.get('nonce');
      const state = encodeURIComponent(url.searchParams.get('state'));
      const target = `${url.searchParams.get('redirect_uri')}#code=test-code&state=${state}&client_info=${clientInfo}`;
      return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(target)})</script>` });
    }
    if (url.pathname.endsWith('/oauth2/v2.0/token')) {
      const now = Math.floor(Date.now() / 1000);
      const claims = { aud: clientId, iss: `https://login.microsoftonline.com/${tenant}/v2.0`, tid: tenant, oid: 'new-user', sub: 'new-user',
        nonce, preferred_username: 'new@example.test', name: 'New User', iat: now, nbf: now, exp: now + 3600 };
      return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { token_type: 'Bearer', scope: 'openid profile email User.Read',
        expires_in: 3600, ext_expires_in: 3600, access_token: 'redirect-token', id_token: `${encode({ alg: 'none' })}.${encode(claims)}.sig`, client_info: clientInfo } });
    }
    if (url.origin !== 'https://session.test') return route.abort();
    if (url.pathname.startsWith('/api/')) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ role: 'PM' }) });
    return route.fulfill({ contentType: url.pathname === '/bundle.js' ? 'text/javascript' : 'text/html',
      body: url.pathname === '/bundle.js' ? bundle : document });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('https://session.test/sign-in?realRedirect');
  await page.getByRole('button', { name: 'Sign in with Microsoft' }).click();
  await page.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
  assert.equal(await page.getByTestId('account').textContent(), 'new@example.test');
  assert.equal(await page.getByText('Unable to finish sign-in').count(), 0);
  assert.deepEqual(errors, []);
});

test('expired sessions requiring interaction reach the normal sign-in screen without an automatic popup', async t => {
  const { page } = await setup(t);
  const expired = await page('/deliverables?expired');
  await expired.getByRole('heading', { name: 'CMS sign-in' }).waitFor();
  assert.equal(new URL(expired.url()).pathname, '/sign-in');
  assert.equal(await expired.evaluate(() => window.authTest.interactiveLogins()), 0);
  assert.equal(await expired.evaluate(() => window.authTest.authHeader()), null);
});

for (const failure of ['unavailable', 'stalled']) {
  test(`restore recovery (${failure}) returns to sign-in and starts a fresh session`, async t => {
    const { first, page } = await setup(t);
    const failed = await page(`/deliverables?${failure}`, { clock: failure === 'stalled' });
    if (failure === 'stalled') {
      await failed.waitForFunction(() => window.authTest.restoreIsPending());
      await failed.clock.fastForward(21000);
    }
    await failed.getByRole('heading', { name: 'Unable to finish sign-in' }).waitFor();
    await Promise.all([
      failed.waitForEvent('load'),
      failed.getByRole('button', { name: 'Return to sign-in' }).click(),
    ]);
    for (const tab of [failed, first]) {
      await tab.getByRole('heading', { name: 'CMS sign-in' }).waitFor();
      assert.equal(await tab.evaluate(() => window.authTest.authHeader()), null);
    }
    assert.deepEqual(await failed.evaluate(() => window.authTest.accounts()), []);
    assert.equal(await failed.evaluate(() => window.authTest.interactiveLogins()), 0);
    await failed.getByRole('button', { name: 'Sign in with Microsoft' }).click();
    await failed.getByRole('heading', { name: 'Protected CMS page' }).waitFor();
  });
}
