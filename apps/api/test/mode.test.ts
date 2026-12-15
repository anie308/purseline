/** Test and live must never mix. Nothing here talks to Kora. */
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { MockKora } from '@agent-wallet/kora-client/mock';
import { claimMode, createApp, createDataSource, OwnerService, PaymentsService } from '../src/index';
import { loadConfig } from '../src/config';

const DATABASE_URL = 'postgres://localhost/unused';
const test = { DATABASE_URL, KORA_MODE: 'sandbox', KORA_SECRET_KEY: 'sk_test_x' };
const live = { DATABASE_URL, KORA_MODE: 'live', KORA_LIVE_SECRET_KEY: 'sk_live_x' };

describe('settings', () => {
  it('match the mode to the command and the key', () => {
    expect(loadConfig(test).kora.mode).toBe('test');
    expect(loadConfig({ DATABASE_URL, KORA_MODE: 'mock' }).kora.mode).toBe('test');
    expect(loadConfig(live, true).kora.mode).toBe('live');
  });

  it.each([
    ['live settings with a normal command', live, false, 'start:live'],
    ['test settings with a live command', test, true, 'KORA_MODE=live'],
    ['a live key in test mode', { ...test, KORA_SECRET_KEY: 'sk_live_x' }, false, 'sk_test_'],
    ['a test key in live mode', { ...live, KORA_LIVE_SECRET_KEY: 'sk_test_x' }, true, 'sk_live_'],
    ['a live key under the test name', { DATABASE_URL, KORA_MODE: 'live', KORA_SECRET_KEY: 'sk_live_x' }, true, 'sk_live_'],
    ['printed approval links in live mode', { ...live, APPROVAL_LINKS: 'console' }, true, 'not allowed in live mode'],
  ])('refuse %s', (_name, env, isLive, message) => {
    expect(() => loadConfig(env, isLive)).toThrow(message);
  });

  it('never repeat a key in an error', () => {
    expect(() => loadConfig({ ...test, KORA_SECRET_KEY: 'sk_live_verysecret' })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('verysecret') }),
    );
  });
});

describe('a live wallet', () => {
  const name = `live_${process.pid}`;
  let admin: ReturnType<typeof createDataSource>;
  let db: ReturnType<typeof createDataSource>;
  let app: Awaited<ReturnType<typeof createApp>>;
  let url: string;
  let owners: OwnerService;

  beforeAll(async () => {
    admin = await createDataSource(inject('databaseUrl')).initialize();
    await admin.query(`CREATE DATABASE ${name}`);
    const address = new URL(inject('databaseUrl'));
    address.pathname = `/${name}`;
    db = await createDataSource(address.href).initialize();
    await db.runMigrations();
    await claimMode(db, 'live');
    const kora = new MockKora(); // pretends to be live, and still sends nothing
    kora.mode = 'live';
    owners = new OwnerService(db, kora);
    app = await createApp(owners, new PaymentsService({ db, kora, webhookSecret: 'x', notifyOwner: async () => {} }));
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await app?.close();
    await db?.destroy();
    await admin?.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin?.destroy();
  });

  it('keeps its database for live only', async () => {
    await claimMode(db, 'live');
    await expect(claimMode(db, 'test')).rejects.toThrow('This database is for live mode');
    await expect(db.query(`UPDATE wallet_mode SET mode = 'test'`)).rejects.toThrow('append-only');
  });

  it('says it is live in its tokens and answers', async () => {
    const { id, token } = await owners.createOwner('Made-up Office Supplies', 'owner@example.com');
    const agent = await owners.createAgent(id, 'procurement');
    expect(token).toMatch(/^awo_live_/);
    expect(agent.token).toMatch(/^awt_live_/);
    const limits = await fetch(`${url}/agent/limits`, { headers: { authorization: `Bearer ${agent.token}` } });
    expect(await limits.json()).toMatchObject({ mode: 'live', limits: null }); // and cannot pay until limits are set
    expect(await (await fetch(`${url}/health`)).json()).toEqual({ ok: true, mode: 'live' });
    expect(await (await fetch(`${url}/a/unknown`)).text()).toContain('This is real money');
  });

  it.each(['awt_test_abc', 'awt_old_style'])('explains itself to the test token %s', async (token) => {
    const response = await fetch(`${url}/agent/limits`, { headers: { authorization: `Bearer ${token}` } });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: 'This is a test token, but this AskOga is in live mode. Check the address and the token.',
    });
  });
});
