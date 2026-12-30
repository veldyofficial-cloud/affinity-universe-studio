// Endpoint test harness: runs lib/app.js handlers against the file-system store adapter
// (same interface as the Vercel Blob adapter) and a fake Monday GraphQL API.
//   node test/harness.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.ADMIN_PASSWORD = 'correct horse battery';
process.env.SESSION_SECRET = 'test-secret-0123456789abcdef';
delete process.env.BLOB_READ_WRITE_TOKEN;
for (const k of Object.keys(process.env)) if (k.startsWith('MONDAY_')) delete process.env[k];

const { handle } = await import('../lib/app.js');
const { createFsStore } = await import('../lib/store-fs.js');
const { _resetRateLimits } = await import('../lib/util.js');

const dir = mkdtempSync(path.join(os.tmpdir(), 'au-test-'));
const store = createFsStore(dir);
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const BASE = 'https://studio.example.com';
const GEO = { 'x-vercel-ip-country': 'US', 'x-vercel-ip-country-region': 'CA', 'x-vercel-ip-city': 'San%20Jose', 'x-vercel-ip-timezone': 'America/Los_Angeles' };
let ipCounter = 1;

async function call(method, p, { body, cookie, headers = {}, raw } = {}) {
  const h = new Headers({ host: 'studio.example.com', 'x-forwarded-proto': 'https', 'x-real-ip': headers.ip || '10.0.0.' + ipCounter, ...headers });
  h.delete('ip');
  if (cookie) h.set('cookie', cookie);
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined && !['GET', 'HEAD'].includes(method)) { payload = JSON.stringify(body); h.set('content-type', 'application/json'); }
  const req = new Request(BASE + '/api/' + p, { method, headers: h, body: payload });
  const res = await handle(req, { store });
  const text = res.body ? Buffer.from(await res.arrayBuffer()) : Buffer.alloc(0);
  let data = null;
  try { data = JSON.parse(text.toString('utf8')); } catch {}
  return { status: res.status, data, text, headers: res.headers, cookies: res.headers.getSetCookie() };
}
const cookieOf = (r, name) => r.cookies.map((c) => c.split(';')[0]).find((c) => c.startsWith(name + '='));

let admin;
const residence = { countryCode: 'US', regionCode: 'CA', region: '', timezone: 'America/Los_Angeles', confirmed: true };
const inquiry = (over = {}) => ({
  id: crypto.randomUUID(), name: '홍길동', contactType: 'phone', contact: '+1 4155550100', country: 'US', callingCode: '+1', phone: '4155550100', kakaoId: null,
  consent: { accepted: true }, source: '인스타그램', sourceDetail: null, course: '아트북', message: '문의합니다', manual: false, timezone: 'America/Los_Angeles', residence, ...over,
});

test('auth: visitor is never admin, login/logout, forged and expired cookies', async () => {
  let r = await call('GET', 'public');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { page: null, admin: false });
  r = await call('POST', 'login', { body: { password: 'wrong' } });
  assert.equal(r.status, 401);
  r = await call('POST', 'login', { body: { password: process.env.ADMIN_PASSWORD, name: '테스터' } });
  assert.equal(r.status, 200);
  const set = r.cookies.find((c) => c.startsWith('au_admin='));
  assert.match(set, /HttpOnly/);
  assert.match(set, /Secure/);
  assert.match(set, /SameSite=Lax/);
  admin = cookieOf(r, 'au_admin');
  r = await call('GET', 'public', { cookie: admin });
  assert.equal(r.data.admin, true);
  // tampered payload
  const [payload, mac] = admin.slice('au_admin='.length).split('.');
  const forgedPayload = Buffer.from(JSON.stringify({ v: 1, exp: Date.now() + 1e9, name: 'x' })).toString('base64url');
  r = await call('GET', 'public', { cookie: `au_admin=${forgedPayload}.${mac}` });
  assert.equal(r.data.admin, false);
  r = await call('GET', 'admin/state', { cookie: `au_admin=${forgedPayload}.${mac}` });
  assert.equal(r.status, 403);
  // expired cookie signed with the real secret
  const { createHmac } = await import('node:crypto');
  const exp = Buffer.from(JSON.stringify({ v: 1, exp: Date.now() - 1000 })).toString('base64url');
  const expMac = createHmac('sha256', process.env.SESSION_SECRET).update(exp).digest('base64url');
  r = await call('GET', 'admin/state', { cookie: `au_admin=${exp}.${expMac}` });
  assert.equal(r.status, 403);
  assert.ok(payload);
  r = await call('POST', 'logout', { cookie: admin });
  assert.match(r.cookies[0], /Max-Age=0/);
});

test('auth: login disabled without ADMIN_PASSWORD / short SESSION_SECRET', async () => {
  const saved = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'short';
  const r = await call('POST', 'login', { body: { password: process.env.ADMIN_PASSWORD } });
  assert.equal(r.status, 503);
  const r2 = await call('GET', 'public', { cookie: admin });
  assert.equal(r2.data.admin, false);
  process.env.SESSION_SECRET = saved;
});

test('auth: every admin endpoint rejects visitors (403)', async () => {
  const endpoints = [
    ['GET', 'admin/state'], ['PUT', 'admin/state'], ['GET', 'admin/links'], ['POST', 'admin/links'], ['PATCH', 'admin/links'],
    ['POST', 'admin/marketers'], ['PATCH', 'admin/marketers'], ['PATCH', 'admin/leads'], ['POST', 'admin/lead-order'], ['POST', 'admin/lead-history'],
    ['POST', 'admin/media'], ['POST', 'admin/media/upload'], ['POST', 'admin/media/complete'], ['POST', 'admin/monday/check'], ['POST', 'admin/monday/sync'],
    ['POST', 'admin/monday/reconcile'], ['POST', 'admin/import'],
  ];
  for (const [m, p] of endpoints) {
    const r = await call(m, p, { body: {} });
    assert.equal(r.status, 403, `${m} ${p} should be 403, got ${r.status}`);
  }
  // cross-site origin is rejected even with a valid cookie
  const r = await call('PUT', 'admin/state', { cookie: admin, body: {}, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  assert.equal((await call('GET', 'nope')).status, 404);
  assert.equal((await call('DELETE', 'public')).status, 405);
});

test('config: revision checks, conflicts, publish', async () => {
  let r = await call('GET', 'admin/state', { cookie: admin });
  assert.equal(r.status, 200);
  assert.equal(r.data.config, null);
  assert.equal(r.data.revision, 0);
  assert.deepEqual([r.data.leads, r.data.trash, r.data.leadOrder, r.data.syncs, r.data.orderRevision, r.data.visits], [[], [], [], [], 0, 0]);
  const page = { title: '제목', description: '설명', courses: [{ id: 'c1', name: '아트북', description: 'd', media: [] }] };
  const config = { page, published: null, rules: [{ id: 'r1', keyword: '클래스', reply: '안녕하세요', enabled: true }] };
  r = await call('PUT', 'admin/state', { cookie: admin, body: { config, revision: 0 } });
  assert.equal(r.status, 200);
  assert.equal(r.data.revision, 1);
  r = await call('PUT', 'admin/state', { cookie: admin, body: { config, revision: 0 } });
  assert.equal(r.status, 409, 'stale revision must conflict');
  assert.equal(r.data.revision, 1);
  // two concurrent writers with the same revision: exactly one wins
  const [a, b] = await Promise.all([1, 2].map(() => call('PUT', 'admin/state', { cookie: admin, body: { config, revision: 1 } })));
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  r = await call('PUT', 'admin/state', { cookie: admin, body: { config: { ...config, published: page }, revision: 2 } });
  assert.equal(r.data.revision, 3);
  r = await call('GET', 'public');
  assert.equal(r.data.page.title, '제목');
  assert.equal(r.data.admin, false);
  r = await call('PUT', 'admin/state', { cookie: admin, body: { config: { page: { title: 1 } }, revision: 3 } });
  assert.equal(r.status, 400);
});

test('residence options', async () => {
  const r = await call('GET', 'residence-options');
  assert.ok(r.data.countries.length > 200);
  assert.ok(r.data.regions.US.length > 40);
});

let marketer, link;
test('marketers & links: create, revision conflict, reassignment rules, history', async () => {
  let r = await call('POST', 'admin/marketers', { cookie: admin, body: { name: '마케터 A', active: true } });
  assert.equal(r.status, 200);
  marketer = r.data.marketer;
  const m2 = (await call('POST', 'admin/marketers', { cookie: admin, body: { name: '마케터 B' } })).data.marketer;
  r = await call('POST', 'admin/links', { cookie: admin, body: { label: 'A 대표 링크', marketer_id: marketer.id, active: true } });
  assert.equal(r.status, 200);
  link = r.data.link;
  assert.match(link.code, /^[a-z0-9]{10}$/);
  r = await call('PATCH', 'admin/links', { cookie: admin, body: { id: link.id, label: 'A 링크', marketer_id: marketer.id, active: true, revision: 99 } });
  assert.equal(r.status, 409);
  r = await call('PATCH', 'admin/marketers', { cookie: admin, body: { id: marketer.id, name: '마케터 A', active: false } });
  assert.equal(r.status, 409, 'cannot retire marketer with active links');
  r = await call('PATCH', 'admin/links', { cookie: admin, body: { id: link.id, label: 'A 링크', marketer_id: m2.id, active: true, revision: 1 } });
  assert.equal(r.status, 200);
  r = await call('PATCH', 'admin/marketers', { cookie: admin, body: { id: m2.id, name: '마케터 B', active: false } });
  assert.equal(r.status, 409);
  r = await call('PATCH', 'admin/links', { cookie: admin, body: { id: link.id, label: 'A 링크', marketer_id: marketer.id, active: true, revision: 2 } });
  assert.equal(r.status, 200);
  r = await call('PATCH', 'admin/marketers', { cookie: admin, body: { id: m2.id, name: '마케터 B (퇴사)', active: false } });
  assert.equal(r.status, 200);
  r = await call('POST', 'admin/links', { cookie: admin, body: { label: 'x', marketer_id: m2.id, active: true } });
  assert.equal(r.status, 400, 'inactive marketer cannot get new links');
  r = await call('GET', 'admin/links', { cookie: admin });
  assert.equal(r.data.links.length, 1);
  assert.equal(r.data.links[0].revision, 3);
  assert.equal(r.data.marketers.length, 2);
  assert.equal(r.data.history.filter((h) => h.link_id === link.id).length, 3);
  assert.equal(r.data.history[0].before_json, null);
});

let visitorCookies;
test('visit: per-session counting and attribution cookie', async () => {
  let r = await call('POST', 'visit', { body: { code: link.code, referrer: '', landingUrl: `${BASE}/consult?ref=${link.code}&utm_source=instagram`, timezone: 'Asia/Seoul' } });
  assert.equal(r.status, 200);
  const sid = cookieOf(r, 'au_sid'), ref = cookieOf(r, 'au_ref');
  assert.ok(sid && ref);
  visitorCookies = `${sid}; ${ref}`;
  r = await call('POST', 'visit', { cookie: visitorCookies, body: { code: link.code, referrer: '', landingUrl: `${BASE}/consult?ref=${link.code}`, timezone: 'Asia/Seoul' } });
  assert.equal(r.data.recorded, true);
  await call('POST', 'visit', { body: { code: '', referrer: 'https://m.blog.naver.com/x', landingUrl: `${BASE}/consult` } });
  await call('POST', 'visit', { body: { code: 'unknown-code', referrer: '', landingUrl: `${BASE}/consult` } });
  r = await call('POST', 'visit', { cookie: admin, body: { code: link.code } });
  assert.equal(r.data.recorded, false, 'admin preview not counted');
  assert.ok(cookieOf(r, 'au_ref')?.includes(link.code), 'admin browser still remembers the marketer link');
  r = await call('GET', 'admin/links', { cookie: admin });
  assert.equal(r.data.links[0].visits, 1, 'same session counted once');
  r = await call('GET', 'admin/state', { cookie: admin });
  assert.equal(r.data.visits, 3);
  r = await call('POST', 'visit', { raw: 'not json', headers: { 'content-type': 'application/json' } });
  assert.equal(r.status, 400);
});

let lead1;
test('inquiries: validation, geo snapshot, attribution, idempotency, rate limit', async () => {
  ipCounter = 50;
  const bad = [
    [{ consent: { accepted: false } }, /동의/],
    [{ name: '  ' }, /이름/],
    [{ phone: '12' }, /자릿수/],
    [{ callingCode: '+0' }, /국가번호/],
    [{ contactType: 'kakao', kakaoId: 'a b' }, /카카오톡/],
    [{ source: '' }, /유입 경로/],
    [{ source: '기타', sourceDetail: '' }, /유입 경로/],
    [{ residence: { ...residence, timezone: 'Asia/Seoul' } }, /시간대/],
    [{ residence: { ...residence, confirmed: false } }, /확인/],
    [{ residence: null }, /거주 국가/],
    [{ id: 'not-a-uuid' }, /형식/],
    [{ message: 'x'.repeat(2001) }, /너무/],
  ];
  for (const [over, re] of bad) {
    _resetRateLimits();
    const r = await call('POST', 'inquiries', { body: inquiry(over), headers: GEO });
    assert.equal(r.status, 400, JSON.stringify(over));
    assert.match(r.data.error, re);
  }
  _resetRateLimits();
  lead1 = inquiry();
  let r = await call('POST', 'inquiries', { cookie: visitorCookies, body: lead1, headers: GEO });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await call('POST', 'inquiries', { cookie: visitorCookies, body: lead1, headers: GEO });
  assert.equal(r.data.duplicate, true, 'double submit is idempotent');
  // visitor claiming manual:true is still treated as a visitor (residence required)
  r = await call('POST', 'inquiries', { body: inquiry({ manual: true, residence: null }) });
  assert.equal(r.status, 400);
  const kakao = await call('POST', 'inquiries', { body: inquiry({ contactType: 'kakao', kakaoId: 'kakao_id1', phone: null, callingCode: null, residence: { countryCode: 'KR', region: '서울특별시', timezone: 'Asia/Seoul', confirmed: true } }) });
  assert.equal(kakao.status, 200);
  for (let i = 0; i < 3; i++) await call('POST', 'inquiries', { body: inquiry() });
  r = await call('POST', 'inquiries', { body: inquiry() });
  assert.equal(r.status, 429, 'sixth inquiry from same IP within 10 min is limited');
  // admin manual add (no residence, no geo)
  r = await call('POST', 'inquiries', { cookie: admin, body: inquiry({ manual: true, residence: null, name: '직접 추가' }), headers: GEO });
  assert.equal(r.status, 200);
  r = await call('GET', 'admin/state', { cookie: admin });
  const l = r.data.leads.find((x) => x.id === lead1.id);
  assert.equal(l.status, '신규 문의');
  assert.equal(l.contact, '+1 4155550100');
  assert.equal(l.locationCountry, '미국');
  assert.equal(l.locationRegion, '캘리포니아 · California');
  assert.equal(l.locationCity, 'San Jose');
  assert.equal(l.locationTimezone, 'America/Los_Angeles');
  assert.equal(l.residence.country, '미국');
  assert.equal(l.residence.region, '캘리포니아 · California');
  assert.equal(l.referralCode, link.code);
  assert.equal(l.marketerId, marketer.id);
  assert.equal(l.marketerName, '마케터 A');
  assert.equal(l.referralChannel, '인스타그램');
  assert.equal(l.channelMethod, 'utm');
  assert.match(l.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(l.opsRevision, 0);
  const manual = r.data.leads.find((x) => x.name === '직접 추가');
  assert.equal(manual.manual, true);
  assert.equal(manual.locationCountry, '확인 불가');
  assert.equal(manual.marketerId, null);
  const kl = r.data.leads.find((x) => x.contactType === 'kakao');
  assert.equal(kl.contact, '카카오톡 ID: kakao_id1');
  assert.equal(kl.residence.region, '서울특별시');
  ipCounter = 1;
});

test('inquiries: simple /consult form takes a class choice, name, age and phone', async () => {
  const simple = (over = {}) => ({ id: crypto.randomUUID(), form: 'simple', course: '마케팅 잘하고 싶어요', name: '박하늘', phone: '010-2222-3333', age: '10', area: '미국/LA', consent: { accepted: true }, ...over });
  const bad = [
    [{ name: '' }, /이름/],
    [{ phone: '' }, /연락처/],
    [{ phone: '1234' }, /연락처/],
    [{ phone: '+1 23' }, /자릿수/],
    [{ age: '' }, /나이/],
    [{ age: '123' }, /나이/],
    [{ age: '0' }, /나이/],
    [{ age: '열살' }, /나이/],
    [{ area: '' }, /거주 지역/],
    [{ course: '' }, /클래스/],
    [{ course: '아무거나' }, /클래스/],
  ];
  for (const [over, re] of bad) {
    _resetRateLimits();
    const r = await call('POST', 'inquiries', { body: simple(over), headers: GEO });
    assert.equal(r.status, 400, JSON.stringify(over));
    assert.match(r.data.error, re);
  }
  _resetRateLimits();
  const ok = [
    [simple(), '+82 1022223333', '10'],
    [simple({ phone: '+1 (213) 555-0100', age: '7살' }), '+1 2135550100', '7'],
    [simple({ phone: '+82 010 4444 5555', age: '08' }), '+82 1044445555', '8'],
    [simple({ phone: '0061 412 345 678' }), '+61 412345678', '10'],
    [simple({ phone: '+852 9123 4567', age: '15세' }), '+852 91234567', '15'],
  ];
  for (const [body, contact, age] of ok) {
    const r = await call('POST', 'inquiries', { body, headers: GEO });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const l = (await call('GET', 'admin/state', { cookie: admin })).data.leads.find((x) => x.id === body.id);
    assert.equal(l.contact, contact);
    assert.equal(l.age, age);
    assert.equal(l.residence, null);
    assert.equal(l.course, '마케팅 잘하고 싶어요');
  }
  _resetRateLimits();
});

test('leads: patch, opsRevision conflict, history, trash/restore, order', async () => {
  let r = await call('PATCH', 'admin/leads', { cookie: admin, body: { id: lead1.id, opsRevision: 0, status: '상담 중' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.lead.opsRevision, 1);
  r = await call('PATCH', 'admin/leads', { cookie: admin, body: { id: lead1.id, opsRevision: 0, status: '보류' } });
  assert.equal(r.status, 409);
  r = await call('PATCH', 'admin/leads', { cookie: admin, body: { id: lead1.id, opsRevision: 1, status: '등록 완료', note: '메모', operations: { paymentStatus: '부분 결제', amount: 300000, paidAmount: 100000, commissionRate: 20, trialDate: '2026-11-20', studentName: '홍길동' }, sync: false } });
  assert.equal(r.status, 200);
  assert.equal(r.data.lead.operations.paidAmount, 100000);
  r = await call('PATCH', 'admin/leads', { cookie: admin, body: { id: lead1.id, opsRevision: 2, operations: { trialDate: 'tomorrow' } } });
  assert.equal(r.status, 400);
  r = await call('PATCH', 'admin/leads', { cookie: admin, body: { id: lead1.id, opsRevision: 2, status: '없는 상태' } });
  assert.equal(r.status, 400);
  r = await call('PATCH', 'admin/leads', { cookie: admin, body: { id: '../../etc', opsRevision: 0 } });
  assert.equal(r.status, 400);
  r = await call('POST', 'admin/lead-history', { cookie: admin, body: { id: lead1.id } });
  assert.equal(r.data.history.length, 3);
  assert.equal(JSON.parse(r.data.history[2].after_json).status, '등록 완료');
  assert.equal(r.data.history[2].actor, '관리자 · 테스터');
  assert.equal(r.data.history[0].actor, '고객 접수');
  const other = (await call('GET', 'admin/state', { cookie: admin })).data.leads.find((x) => x.name === '직접 추가');
  r = await call('PATCH', 'admin/leads', { cookie: admin, body: { id: other.id, opsRevision: 0, deleted: true } });
  let s = (await call('GET', 'admin/state', { cookie: admin })).data;
  assert.ok(s.trash.some((x) => x.id === other.id));
  assert.ok(!s.leads.some((x) => x.id === other.id));
  r = await call('PATCH', 'admin/leads', { cookie: admin, body: { id: other.id, opsRevision: 1, deleted: false } });
  s = (await call('GET', 'admin/state', { cookie: admin })).data;
  assert.ok(s.leads.some((x) => x.id === other.id));
  const ids = s.leads.map((x) => x.id).reverse();
  r = await call('POST', 'admin/lead-order', { cookie: admin, body: { ids, revision: 0 } });
  assert.equal(r.status, 200);
  r = await call('POST', 'admin/lead-order', { cookie: admin, body: { ids, revision: 0 } });
  assert.equal(r.status, 409);
  s = (await call('GET', 'admin/state', { cookie: admin })).data;
  assert.deepEqual(s.leadOrder, ids);
  assert.equal(s.orderRevision, 1);
});

test('media: upload raw body, fetch, range, type/size limits', async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2000, 7)]);
  let r = await call('POST', 'admin/media', { cookie: admin, raw: png, headers: { 'content-type': 'image/png', 'x-file-name': encodeURIComponent('코스 사진.png') } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const m = r.data;
  assert.deepEqual([m.kind, m.type, m.size, m.name], ['image', 'image/png', png.length, '코스 사진.png']);
  r = await call('GET', 'media/' + m.id);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  assert.ok(r.text.equals(png));
  r = await call('GET', 'media/' + m.id, { headers: { range: 'bytes=0-7' } });
  assert.equal(r.status, 206);
  assert.equal(r.text.length, 8);
  assert.match(r.headers.get('content-range'), /^bytes 0-7\/2008$/);
  r = await call('POST', 'admin/media', { cookie: admin, raw: 'x', headers: { 'content-type': 'text/html' } });
  assert.equal(r.status, 415);
  r = await call('POST', 'admin/media', { cookie: admin, raw: Buffer.alloc(10 * 1024 * 1024 + 1), headers: { 'content-type': 'image/jpeg' } });
  assert.equal(r.status, 413);
  r = await call('POST', 'admin/media', { raw: png, headers: { 'content-type': 'image/png' } });
  assert.equal(r.status, 403);
  assert.equal((await call('GET', 'media/' + crypto.randomUUID())).status, 404);
  assert.equal((await call('GET', 'media/..%2F..%2Fconfig')).status, 404);
  r = await call('POST', 'admin/media/upload', { cookie: admin, body: { type: 'blob.generate-client-token', payload: {} } });
  assert.equal(r.status, 501, 'client upload needs real Vercel Blob');
  // the page config accepts uploaded media references
  const st = (await call('GET', 'admin/state', { cookie: admin })).data;
  const page = { ...st.config.page, courses: [{ ...st.config.page.courses[0], media: [m], coverId: m.id }] };
  r = await call('PUT', 'admin/state', { cookie: admin, body: { config: { ...st.config, page, published: page }, revision: st.revision } });
  assert.equal(r.status, 200);
  assert.equal((await call('GET', 'public')).data.page.courses[0].media[0].id, m.id);
});

// ---------- fake Monday ----------
function fakeMonday() {
  const s = { items: new Map(), updates: [], nextId: 1000, fail: null, calls: [] };
  const boards = s.boards = {
    111: { id: '111', name: '[TEST] AF DISTANCE', columns: [{ id: 'name', title: 'Name', type: 'name' }, { id: 'subitems', title: 'Subitems', type: 'subtasks', settings_str: '{"boardIds":[112]}' }] },
    112: { id: '112', name: 'Subitems of DISTANCE', columns: [{ id: 'name', type: 'name' }, { id: 'text_contact', title: '연락처', type: 'text' }, { id: 'status_1', title: '상태', type: 'status' }, { id: 'date_1', title: '트라이얼', type: 'date' }] },
    222: { id: '222', name: '[TEST] 2026 REVENUE', columns: [{ id: 'name', type: 'name' }, { id: 'numbers_cost', title: '비용', type: 'numbers' }, { id: 'status_pay', title: '결제', type: 'status' }, { id: 'check_20', title: '20%', type: 'checkbox' }] },
  };
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) !== 'https://api.monday.com/v2') return original(url, init);
    const { query, variables: v } = JSON.parse(init.body);
    const op = /\{\s*(\w+)/.exec(query.replace(/^(query|mutation)[^{]*/, ''))[1];
    s.calls.push(op);
    if (init.headers.Authorization !== 'tok') return new Response('{}', { status: 401 });
    if (s.fail === op) { s.fail = null; throw new TypeError('fetch failed (socket hang up)'); }
    const ok = (data) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } });
    const mk = (name, board, parent) => { const id = String(s.nextId++); s.items.set(id, { id, name, board: { id: board }, parent_item: parent ? { id: parent } : null, values: {} }); return s.items.get(id); };
    switch (op) {
      case 'boards': return ok({ boards: v.ids.map((id) => boards[id]).filter(Boolean) });
      case 'items_page_by_column_values': return ok({ items_page_by_column_values: { items: [...s.items.values()].filter((i) => i.board.id === v.b && v.v.includes(i.name)).map((i) => ({ ...i, subitems: [...s.items.values()].filter((x) => x.parent_item?.id === i.id).map((x) => ({ ...x, created_at: '2026-12-30T00:00:00Z', column_values: Object.entries(x.values).map(([id, t]) => ({ id, text: t?.label || t?.date || String(t) })) })) })) } });
      case 'create_item': return ok({ create_item: mk(v.n, v.b) });
      case 'create_subitem': return ok({ create_subitem: mk(v.n, '112', v.p) });
      case 'create_update': { const u = { id: String(s.nextId++), item: v.i, body: v.b }; s.updates.push(u); return ok({ create_update: { id: u.id } }); }
      case 'change_multiple_column_values': { const it = s.items.get(v.i); Object.assign(it.values, JSON.parse(v.v)); return ok({ change_multiple_column_values: { id: v.i } }); }
      case 'items': return ok({ items: v.ids.map((id) => s.items.get(id)).filter(Boolean) });
      default: return new Response(JSON.stringify({ errors: [{ message: 'unknown ' + op }] }), { status: 200 });
    }
  };
  return s;
}

test('monday: clear errors when not configured', async () => {
  let r = await call('POST', 'admin/monday/check', { cookie: admin, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.ready, false);
  assert.match(r.data.summary, /MONDAY_API_TOKEN/);
  assert.equal(r.data.checks.length, 2);
  r = await call('POST', 'admin/monday/sync', { cookie: admin, body: { id: lead1.id, opsRevision: 2, confirm: true } });
  assert.equal(r.status, 503);
  assert.equal(r.data.provider.status, 'binding_unavailable');
  r = await call('POST', 'admin/monday/reconcile', { cookie: admin, body: { id: lead1.id } });
  assert.equal(r.status, 503);
  process.env.MONDAY_API_TOKEN = 'tok';
  process.env.MONDAY_DISTANCE_BOARD_ID = '111';
  process.env.MONDAY_REVENUE_BOARD_ID = '222';
  process.env.MONDAY_DISTANCE_COLUMNS = '{oops';
  r = await call('POST', 'admin/monday/check', { cookie: admin, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.ready, false);
  assert.match(r.data.summary, /JSON/);
});

test('monday: check, sync (create then update), ambiguous failure -> review -> reconcile', async () => {
  const fake = fakeMonday();
  process.env.MONDAY_DISTANCE_COLUMNS = JSON.stringify({ contact: 'text_contact', status: 'status_1', trialDate: 'date_1' });
  process.env.MONDAY_REVENUE_COLUMNS = JSON.stringify({ cost: 'numbers_cost', revenueStatus: 'status_pay', commission20: 'check_20' });
  let r = await call('POST', 'admin/monday/check', { cookie: admin, body: {} });
  assert.equal(r.data.ready, true, JSON.stringify(r.data));
  process.env.MONDAY_API_TOKEN = 'bad';
  r = await call('POST', 'admin/monday/check', { cookie: admin, body: {} });
  assert.equal(r.data.ready, false);
  assert.match(r.data.summary, /토큰/);
  process.env.MONDAY_API_TOKEN = 'tok';

  r = await call('POST', 'admin/monday/sync', { cookie: admin, body: { id: lead1.id, opsRevision: 1, confirm: true } });
  assert.equal(r.status, 409, 'stale opsRevision');
  r = await call('POST', 'admin/monday/sync', { cookie: admin, body: { id: lead1.id, opsRevision: 2 } });
  assert.equal(r.status, 400, 'confirm required');
  r = await call('POST', 'admin/monday/sync', { cookie: admin, body: { id: lead1.id, opsRevision: 2, confirm: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const items = [...fake.items.values()];
  const month = items.find((i) => i.board.id === '111');
  const sub = items.find((i) => i.board.id === '112');
  const rev = items.find((i) => i.board.id === '222');
  assert.match(month.name, /^\d{4}\.\d{2}$/);
  assert.equal(sub.name, '홍길동');
  assert.equal(sub.parent_item.id, month.id);
  assert.deepEqual(sub.values, { text_contact: '+1 4155550100', status_1: { label: '등록 완료' }, date_1: { date: '2026-11-20' } });
  assert.equal(fake.updates.length, 0, '1차 sync never posts a 말풍선');
  assert.deepEqual(rev.values, { numbers_cost: '100000', status_pay: { label: 'SPLIT' }, check_20: { checked: 'true' } });
  let s = (await call('GET', 'admin/state', { cookie: admin })).data.syncs.find((x) => x.lead_id === lead1.id);
  assert.equal(s.state, 'synced');
  assert.equal(s.destinations.distance.itemId, sub.id);
  assert.equal(s.destinations.revenue.itemId, rev.id);
  // second sync updates the same items
  const before = fake.items.size;
  r = await call('POST', 'admin/monday/sync', { cookie: admin, body: { id: lead1.id, opsRevision: 2, confirm: true } });
  assert.equal(r.status, 200);
  assert.equal(fake.items.size, before, 'no duplicates on re-sync');
  assert.equal(fake.updates.length, 0, 'no 말풍선 on re-sync either');
  // editing a synced lead marks it pending again
  await call('PATCH', 'admin/leads', { cookie: admin, body: { id: lead1.id, opsRevision: 2, note: '수정' } });
  s = (await call('GET', 'admin/state', { cookie: admin })).data.syncs.find((x) => x.lead_id === lead1.id);
  assert.equal(s.state, 'pending');

  // ambiguous network failure while creating -> review; further syncs are blocked
  const l2 = (await call('GET', 'admin/state', { cookie: admin })).data.leads.find((x) => x.contactType === 'kakao');
  fake.fail = 'create_subitem';
  r = await call('POST', 'admin/monday/sync', { cookie: admin, body: { id: l2.id, opsRevision: 0, confirm: true } });
  assert.equal(r.status, 502);
  s = (await call('GET', 'admin/state', { cookie: admin })).data.syncs.find((x) => x.lead_id === l2.id);
  assert.equal(s.state, 'review');
  r = await call('POST', 'admin/monday/sync', { cookie: admin, body: { id: l2.id, opsRevision: 0, confirm: true } });
  assert.equal(r.status, 409);
  assert.equal(r.data.provider.status, 'review_required');
  // reconcile: wrong item is rejected, empty ids = nothing was created
  fake.items.get(sub.id).name = '다른 고객';
  r = await call('POST', 'admin/monday/reconcile', { cookie: admin, body: { id: l2.id, distanceId: sub.id, revenueId: '' } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /고객 이름/);
  r = await call('POST', 'admin/monday/reconcile', { cookie: admin, body: { id: l2.id, distanceId: 'abc' } });
  assert.equal(r.status, 400);
  r = await call('POST', 'admin/monday/reconcile', { cookie: admin, body: { id: l2.id, distanceId: '', revenueId: '' } });
  assert.equal(r.status, 200);
  r = await call('POST', 'admin/monday/sync', { cookie: admin, body: { id: l2.id, opsRevision: 0, confirm: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.summary, /Revenue는 등록 완료 건만/);
  s = (await call('GET', 'admin/state', { cookie: admin })).data.syncs.find((x) => x.lead_id === l2.id);
  assert.equal(s.destinations.revenue.state, 'skipped');
  for (const k of Object.keys(process.env)) if (k.startsWith('MONDAY_')) delete process.env[k];
});

test('monday: new visitor inquiry is sent automatically to the month item with default columns', async () => {
  const fake = fakeMonday();
  fake.boards[112].columns.push(
    { id: 'text67', title: 'CONTACT', type: 'text' }, { id: 'date', title: 'DATE', type: 'date' },
    { id: 'text_mkpjw31r', title: 'NATION', type: 'text' }, { id: 'text6', title: '상담내용', type: 'text' }, { id: 'text7', title: 'AGE', type: 'text' },
    { id: 'color_mkp67xev', title: '문의 채널', type: 'status', settings_str: JSON.stringify({ labels: { 0: '인스타그램', 1: '스레드' } }) },
    { id: 'color_mm0cbg10', title: '경로', type: 'status', settings_str: JSON.stringify({ labels: { 0: '김시우님' } }) },
  );
  process.env.MONDAY_API_TOKEN = 'tok';
  process.env.MONDAY_DISTANCE_BOARD_ID = '111';
  const ip = { 'x-forwarded-for': '10.77.0.1', 'x-real-ip': '10.77.0.1' };
  // existing month item is reused
  const month = (await import('../lib/monday.js')).monthName(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date()));
  fake.items.set('900', { id: '900', name: month, board: { id: '111' }, parent_item: null, values: {} });
  let r = await call('POST', 'inquiries', { body: inquiry({ name: '김다정', country: 'KR', callingCode: '+82', phone: '1066665907', source: '스레드', course: '그림책', message: '', residence: { countryCode: 'KR', region: '울산', timezone: 'Asia/Seoul', confirmed: true } }), headers: ip });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const sub = [...fake.items.values()].find((i) => i.name === '김다정');
  assert.ok(sub, 'subitem created');
  assert.equal(sub.parent_item.id, '900');
  assert.equal([...fake.items.values()].filter((i) => i.board.id === '111').length, 1, 'no duplicate month item');
  assert.equal(sub.values.text67, '010-6666-5907', JSON.stringify(sub.values));
  assert.equal(sub.values.text_mkpjw31r, '한국(울산)');
  assert.deepEqual(sub.values.color_mkp67xev, { label: '스레드' });
  assert.equal(fake.updates.length, 0, '1차 never posts a 말풍선 (reserved for the 2차 survey)');
  let s = (await call('GET', 'admin/state', { cookie: admin })).data.syncs.find((x) => x.lead_id === r.data.id);
  assert.equal(s.state, 'synced');
  // simple /consult form (class choice, name, age, phone) -> subitem only, age in AGE, choice in 상담내용
  r = await call('POST', 'inquiries', { body: { id: crypto.randomUUID(), form: 'simple', course: '포트폴리오가 필요해요', name: '이서윤', age: '9', area: '호주/시드니', phone: '010-1234-5678', consent: { accepted: true } }, headers: ip });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const simpleSub = [...fake.items.values()].find((i) => i.name === '이서윤');
  assert.equal(simpleSub.parent_item.id, '900');
  assert.equal(simpleSub.values.text67, '010-1234-5678');
  assert.equal(simpleSub.values.text7, '9');
  assert.equal(simpleSub.values.text_mkpjw31r, '호주/시드니');
  assert.equal(simpleSub.values.text6, '포트폴리오가 필요해요');
  assert.equal(fake.updates.length, 0);
  // optional extra contact, chosen channel, free text; international number keeps the typed grouping with hyphens
  r = await call('POST', 'inquiries', { body: { id: crypto.randomUUID(), form: 'simple', course: '포트폴리오가 필요해요', name: '박하늘', age: '11', area: '미국/LA', phone: '+1 213 555 0100', altContact: 'sky_kakao', source: '인스타그램', message: '주말 수업도 가능한가요?', consent: { accepted: true } }, headers: ip });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const extraSub = [...fake.items.values()].find((i) => i.name === '박하늘');
  assert.equal(extraSub.values.text67, '+1 213-555-0100 / sky_kakao');
  assert.deepEqual(extraSub.values.color_mkp67xev, { label: '인스타그램' });
  assert.equal(extraSub.values.text6, '포트폴리오가 필요해요 / 주말 수업도 가능한가요?');
  r = await call('POST', 'inquiries', { body: { id: crypto.randomUUID(), form: 'simple', course: '포트폴리오가 필요해요', name: '정바다', age: '12', area: '영국', phone: '+447911123456', source: '기타', sourceDetail: '전단지', consent: { accepted: true } }, headers: ip });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const otherSub = [...fake.items.values()].find((i) => i.name === '정바다');
  assert.equal(otherSub.values.text67, '+44 7911123456');
  assert.equal(otherSub.values.color_mkp67xev, undefined);
  assert.equal(otherSub.values.text6, '포트폴리오가 필요해요 / (유입: 전단지)');
  // unknown status labels are never created; Monday failure does not fail the submission
  fake.fail = 'create_subitem';
  r = await call('POST', 'inquiries', { body: inquiry({ name: '실패테스트', source: '기타', sourceDetail: '전단지' }), headers: ip });
  assert.equal(r.status, 200);
  s = (await call('GET', 'admin/state', { cookie: admin })).data.syncs.find((x) => x.lead_id === r.data.id);
  assert.equal(s.state, 'review');
  for (const k of Object.keys(process.env)) if (k.startsWith('MONDAY_')) delete process.env[k];
});

test('storage down: the page opens and an inquiry still reaches Monday, once', async () => {
  const broken = new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : async () => { throw new Error('This store has been suspended.'); }) });
  const send = async (path, body, cookie) => {
    const res = await handle(new Request(BASE + '/api/' + path, { method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', origin: BASE, 'x-forwarded-for': '10.88.0.1', 'x-real-ip': '10.88.0.1', ...(cookie ? { cookie } : {}) } }), { store: broken });
    return { status: res.status, data: await res.json(), cookies: res.headers.getSetCookie() };
  };
  let r = await send('visit', { code: 'nolinklike1', referrer: '', landingUrl: BASE + '/consult?ref=nolinklike1', timezone: 'Asia/Seoul' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.recorded, false);
  const ref = cookieOf(r, 'au_ref');
  assert.match(decodeURIComponent(ref), /nolinklike1/);
  const form = (name) => ({ id: crypto.randomUUID(), form: 'simple', course: '포트폴리오가 필요해요', name, age: '9', area: '한국', phone: '010-1234-5678', consent: { accepted: true } });
  r = await send('inquiries', form('몬데이없음'), ref);
  assert.equal(r.status, 500, 'without storage and Monday the customer is told');

  const fake = fakeMonday();
  fake.boards[112].columns.push({ id: 'text67', title: 'CONTACT', type: 'text' }, { id: 'text6', title: '상담내용', type: 'text' });
  process.env.MONDAY_API_TOKEN = 'tok';
  process.env.MONDAY_DISTANCE_BOARD_ID = '111';
  const body = form('저장소중단');
  const [a, b] = await Promise.all([send('inquiries', body, ref), send('inquiries', body, ref)]);
  assert.deepEqual([a.status, b.status], [200, 200], JSON.stringify([a.data, b.data]));
  const subs = [...fake.items.values()].filter((i) => i.name === '저장소중단');
  assert.equal(subs.length, 1, 'one subitem for one form');
  assert.equal(subs[0].values.text67, '010-1234-5678');
  assert.match(subs[0].values.text6, /유입 링크: nolinklike1/);

  // a link code the site knows gets its 경로 label from the labels of the board, and no code in the text
  fake.boards[112].columns.push({ id: 'color_mm0cbg10', title: '경로', type: 'status', settings_str: JSON.stringify({ labels: { 0: '홍길동님', 1: '밸디님', 5: '' } }) });
  const row = (name) => [...fake.items.values()].find((i) => i.name === name).values;
  const known = cookieOf(await send('visit', { code: 'jnnrvgcy26', referrer: '', landingUrl: BASE + '/consult?ref=jnnrvgcy26' }), 'au_ref');
  assert.equal((await send('inquiries', form('라벨자동'), known)).status, 200);
  assert.deepEqual(row('라벨자동').color_mm0cbg10, { label: '밸디님' });
  assert.doesNotMatch(row('라벨자동').text6, /유입 링크/);
  // the admin page can still show them, read from Monday; nobody else can
  const recent = async (cookie) => handle(new Request(BASE + '/api/admin/recent', { headers: { origin: BASE, ...(cookie ? { cookie } : {}) } }), { store: broken });
  assert.notEqual((await recent()).status, 200);
  const list = await (await recent(admin)).json();
  const seen = list.leads.find((l) => l.name === '라벨자동');
  assert.equal(seen.route, '밸디님'); assert.equal(seen.contact, '010-1234-5678');
  assert.equal(list.links.find((l) => l.code === 'jnnrvgcy26').label, '밸디님');
  assert.equal(list.links.find((l) => l.code === '5eprnacvbx').label, '');
  // no such label on the board: nothing is guessed, the code stays readable
  const unlabelled = cookieOf(await send('visit', { code: '5eprnacvbx', referrer: '', landingUrl: BASE + '/consult' }), 'au_ref');
  assert.equal((await send('inquiries', form('라벨없음'), unlabelled)).status, 200);
  assert.equal(row('라벨없음').color_mm0cbg10, undefined);
  assert.match(row('라벨없음').text6, /유입 링크: 5eprnacvbx/);
  fake.fail = 'create_subitem';
  r = await send('inquiries', form('둘다실패'), ref);
  assert.notEqual(r.status, 200, 'never says received when nothing was stored');
  for (const k of Object.keys(process.env)) if (k.startsWith('MONDAY_')) delete process.env[k];
});

test('import: backup JSON is ingested idempotently', async () => {
  const backup = {
    page: { title: '가져온 페이지', description: 'd', courses: [{ name: '픽처북', description: '' }] },
    published: null,
    leads: [
      { id: 'legacy-1', name: '기존 고객', contact: '+82 1012345678', contactType: 'phone', course: '픽처북', source: '블로그', date: '2026-10-01', status: '상담 중', message: '', submittedAt: '2026-10-01T01:00:00.000Z', operations: { paymentStatus: '결제 확인' }, opsRevision: 4 },
      { id: crypto.randomUUID(), name: '두번째', contact: '카카오톡 ID: abc', course: '아트북', source: '기타', date: '2026-10-02', status: '신규 문의', message: 'm' },
    ],
    rules: [{ id: 'r9', keyword: '수강료', reply: '안내', enabled: true }],
    posts: [], events: [],
    links: [{ id: 'old-link', code: 'oldcode123', label: '이전 링크', marketer_id: 'old-mkt', active: 1, visits: 42, revision: 3 }],
    marketers: [{ id: 'old-mkt', name: '이전 마케터', active: 1 }],
    history: [{ link_id: 'old-link', before_json: null, after_json: '{"active":true,"marketer_id":"old-mkt"}', at: '2026-09-01T00:00:00Z', actor: 'staff@x' }],
  };
  let r = await call('POST', 'admin/import', { body: backup });
  assert.equal(r.status, 403);
  r = await call('POST', 'admin/import', { cookie: admin, body: backup });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.created, { marketers: 1, links: 1, history: 1, leads: 2 });
  assert.equal(r.data.skipped.config, 1, 'existing config kept unless replaceConfig');
  r = await call('POST', 'admin/import', { cookie: admin, body: backup });
  assert.deepEqual(r.data.created, {});
  assert.equal(r.data.skipped.leads, 2);
  r = await call('POST', 'admin/import?replaceConfig=1', { cookie: admin, body: { page: backup.page, published: null, rules: backup.rules } });
  assert.equal(r.data.created.config, 1);
  const s = (await call('GET', 'admin/state', { cookie: admin })).data;
  assert.equal(s.config.page.title, '가져온 페이지');
  const legacy = s.leads.find((x) => x.id === 'legacy-1');
  assert.equal(legacy.status, '상담 중');
  assert.equal(legacy.opsRevision, 4);
  assert.equal(legacy.imported, true);
  assert.equal(s.visits, 3 + 42);
  const links = (await call('GET', 'admin/links', { cookie: admin })).data;
  assert.equal(links.links.find((l) => l.id === 'old-link').visits, 42);
  // imported legacy lead can be edited with its preserved opsRevision
  r = await call('PATCH', 'admin/leads', { cookie: admin, body: { id: 'legacy-1', opsRevision: 4, status: '등록 완료' } });
  assert.equal(r.status, 200);
  // the UI's "import from this browser" path (POST inquiries with imported:true)
  r = await call('POST', 'inquiries', { cookie: admin, body: inquiry({ manual: true, imported: true, residence: null, status: '보류', date: '2026-09-09', submittedAt: '2026-09-09T03:00:00Z' }) });
  assert.equal(r.status, 200);
  const imp = (await call('GET', 'admin/state', { cookie: admin })).data.leads.find((x) => x.date === '2026-09-09');
  assert.equal(imp.status, '보류');
});

test('munifom: CORS, validation and one subitem under 문의폼 with clean columns', async () => {
  const { handleMunifom, submitMunifom, parseSubmission, INTERESTS, EXPECTATIONS } = await import('../lib/munifom.js');
  const O = 'https://veldyofficial-cloud.github.io';
  const pre = await handleMunifom(new Request('https://x/api/munifom', { method: 'OPTIONS', headers: { Origin: O } }));
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), O);
  const bad = await handleMunifom(new Request('https://x/api/munifom', { method: 'POST', headers: { Origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' }));
  assert.equal(bad.status, 403);
  assert.throws(() => parseSubmission({ phone: '010-1111-2222', interests: ['x'], expectation: EXPECTATIONS[0] }), /관심사/);
  const calls = [];
  const fake = async (_u, init) => {
    const { query, variables } = JSON.parse(init.body);
    calls.push({ query, variables });
    const d = query.includes('items(ids') ? { items: [{ id: '2925229218', name: '문의폼', board: { id: '5026530757' } }] }
      : query.includes('boards(ids') ? { boards: [{ id: '5026530757', columns: [{ id: 'subitems', type: 'subtasks', settings_str: '{"boardIds":[5026530760]}' }] }] }
      : query.includes('items_page_by_column_values') ? { items_page_by_column_values: { items: [{ id: '9', name: '김아진', parent_item: { id: '77' } }] } }
      : query.includes('create_subitem') ? { create_subitem: { id: '500', board: { id: '5026530760' } } }
      : query.includes('create_update') ? { create_update: { id: '700' } }
      : { change_multiple_column_values: { id: '500' } };
    return new Response(JSON.stringify({ data: d }), { status: 200 });
  };
  const s = parseSubmission({ phone: '010-4786-7213', interests: [INTERESTS[0], INTERESTS[2]], expectation: EXPECTATIONS[1], notes: '  아이패드 \n 있어요 ' });
  const r = await submitMunifom(s, { token: 't' }, fake);
  // matched the 1차 subitem by phone -> answers go to its 말풍선, no extra row
  assert.equal(r.matched, true);
  assert.equal(r.id, '9');
  assert.ok(calls.find((c) => c.query.includes('items_page_by_column_values')).variables.v.includes('010-4786-7213'));
  assert.ok(!calls.some((c) => c.query.includes('create_subitem')));
  const up = calls.find((c) => c.query.includes('create_update'));
  assert.equal(up.variables.i, '9');
  assert.match(up.variables.b, /2차 설문 응답/);
  assert.match(up.variables.b, /<strong>관심사<\/strong>: /);
  assert.match(up.variables.b, /아이패드 있어요/);
});

test('munifom: phone variants match the 1차 CONTACT formats', async () => {
  const { phoneVariants } = await import('../lib/munifom.js');
  assert.ok(phoneVariants('01047867213').includes('010-4786-7213'));
  assert.ok(phoneVariants('+82 10-4786-7213').includes('010-4786-7213'));
  assert.ok(phoneVariants('+1 (415) 555-0100').includes('+1 4155550100'));
  assert.ok(phoneVariants('+852 9123 4567').includes('+852 91234567'));
});

test('munifom: 1차 CONTACT with an extra contact or hyphens still gets the 말풍선', async () => {
  const { phoneMatch, submitMunifom, parseSubmission, INTERESTS, EXPECTATIONS } = await import('../lib/munifom.js');
  assert.equal(phoneMatch('010-4786-7213 / parent@example.com', '010 4786 7213'), 2);
  assert.equal(phoneMatch('010-4786-7213 / 카톡 1234', '+82 10-4786-7213'), 2);
  assert.equal(phoneMatch('+1 213-555-0100', '+1 (213) 555 0100'), 2);
  assert.equal(phoneMatch('+1 213-555-0100 / kakao', '213-555-0100'), 1);
  assert.equal(phoneMatch('+61 412-345-678', '0412 345 678'), 1);
  assert.equal(phoneMatch('010-9999-7213', '010-4786-7213'), 0);
  assert.equal(phoneMatch('카톡 ID: 01047867213', '010-4786-7213'), 0);
  const run = async (items, phone, { searchFails = false } = {}) => {
    const updates = [];
    const fake = async (_u, init) => {
      const { query, variables } = JSON.parse(init.body);
      if (query.includes('items_page(') && searchFails) return new Response(JSON.stringify({ errors: [{ message: 'x' }] }), { status: 200 });
      if (query.includes('create_update')) updates.push(variables.i);
      const d = query.includes('items_page(') ? { boards: [{ items_page: { items } }] }
        : query.includes('items(ids') ? { items: [{ id: '2925229218', board: { id: '10' } }] }
        : query.includes('boards(ids') ? { boards: [{ id: '10', columns: [{ id: 'subitems', type: 'subtasks', settings_str: '{"boardIds":[11]}' }] }] }
        : query.includes('items_page_by_column_values') ? { items_page_by_column_values: { items: searchFails ? [{ id: '5', name: 'exact', parent_item: { id: '77' } }] : [] } }
        : query.includes('create_subitem') ? { create_subitem: { id: '500', board: { id: '11' } } }
        : query.includes('create_update') ? { create_update: { id: '1' } } : { change_multiple_column_values: { id: '500' } };
      return new Response(JSON.stringify({ data: d }), { status: 200 });
    };
    const r = await submitMunifom(parseSubmission({ phone, interests: [INTERESTS[0]], expectation: EXPECTATIONS[0] }), { token: 't' }, fake);
    return { ...r, updates };
  };
  const item = (id, text, parent = '77') => ({ id, name: 'n' + id, parent_item: { id: parent }, column_values: [{ text }] });
  let r = await run([item('8', '010-4786-7213 / a@b.c'), item('9', '010-4786-7213'), item('12', '010-1111-7213'), item('99', '010-4786-7213', '2925229218')], '01047867213');
  assert.deepEqual([r.matched, r.id, r.updates], [true, '9', ['9']], 'newest 1차 row, never the 문의폼 fallback rows');
  r = await run([item('3', '+1 213-555-0100'), item('4', '+52 213-555-0100')], '213-555-0100');
  assert.equal(r.matched, false, 'ambiguous local number is not guessed');
  r = await run([], '010-4786-7213', { searchFails: true });
  assert.equal(r.id, '5', 'falls back to the exact lookup');
});

test('munifom: roadmap validates required answers, two-goal limit and conditional other answers', async () => {
  const { parseSubmission, ROADMAP_INTERESTS, ROADMAP_EXPECTATIONS, CLASS_TYPES, CLASS_LANGUAGES, PERSONALITIES } = await import('../lib/munifom.js');
  const valid = {
    schemaVersion: 2, applicantName: '홍길동', phone: '+1 (415) 555-0100', location: '미국 LA',
    studentName: '김하늘', birthDate: '050317', classType: CLASS_TYPES[0], classLanguage: CLASS_LANGUAGES[1],
    interests: [ROADMAP_INTERESTS[0], '기타'], interestsOther: '종이 조형',
    expectations: [ROADMAP_EXPECTATIONS[0], '기타'], expectationsOther: '전시 준비',
    personality: '기타', personalityOther: '꼼꼼한 편', preferredSchedule: '화요일 오후 5시',
    alternativeSchedule: '토요일 오후 2시', notes: '기기 호환 여부가 궁금합니다.',
  };
  const parsed = parseSubmission(valid);
  assert.deepEqual(parsed, valid);
  assert.equal(parsed.birthDate, '050317');
  for (const field of ['applicantName', 'phone', 'studentName', 'birthDate', 'classType', 'classLanguage', 'personality', 'preferredSchedule']) {
    assert.throws(() => parseSubmission({ ...valid, [field]: '' }), { status: 400 }, `required: ${field}`);
  }
  for (const field of ['interests', 'expectations']) {
    assert.throws(() => parseSubmission({ ...valid, [field]: [] }), { status: 400 }, `required: ${field}`);
  }
  assert.throws(() => parseSubmission({ ...valid, expectations: ROADMAP_EXPECTATIONS.slice(0, 3) }), /최대 2개/);
  assert.throws(() => parseSubmission({ ...valid, interests: ['임의의 선택지'] }), { status: 400 });
  assert.throws(() => parseSubmission({ ...valid, birthDate: '150231' }), { status: 400 });
  assert.throws(() => parseSubmission({ ...valid, birthDate: 50317 }), { status: 400 });
  assert.equal(parseSubmission({ ...valid, birthDate: '000229' }).birthDate, '000229');
  for (const phone of ['+-------', '123456', '+1234567890123456', '010-문자-0000']) {
    assert.throws(() => parseSubmission({ ...valid, phone }), { status: 400 });
  }
  for (const other of ['interestsOther', 'expectationsOther', 'personalityOther']) {
    assert.throws(() => parseSubmission({ ...valid, [other]: '  ' }), { status: 400 });
  }
  const withoutOther = parseSubmission({
    ...valid, interests: [ROADMAP_INTERESTS[0]], expectations: [ROADMAP_EXPECTATIONS[0]],
    personality: PERSONALITIES[0], alternativeSchedule: '', notes: '',
  });
  assert.equal(withoutOther.interestsOther, '');
  assert.equal(withoutOther.expectationsOther, '');
  assert.equal(withoutOther.personalityOther, '');
  assert.equal(withoutOther.notes, '');
  assert.throws(() => parseSubmission({ ...valid, notes: '가'.repeat(2001) }), { status: 400 });
  assert.throws(() => parseSubmission({ ...valid, schemaVersion: 4 }), { status: 400 });
});

test('munifom: current survey (v3) requires location, keeps personality optional and stores Q1-Q8', async () => {
  const { parseSubmission, inquiryText, munifomUpdateBody, SURVEY_INTERESTS, SURVEY_EXPECTATIONS, CLASS_TYPES } = await import('../lib/munifom.js');
  const valid = {
    schemaVersion: 3, applicantName: '홍길동', phone: '010-0000-0000', location: '캐나다 토론토',
    studentName: '김하늘', birthDate: '160101', interests: [SURVEY_INTERESTS[1], '기타'], interestsOther: '종이 조형',
    expectations: [SURVEY_EXPECTATIONS[4]], expectationsOther: '', personality: '', personalityOther: '',
    classType: CLASS_TYPES[2], classLanguage: '상담 후 결정', notes: '',
  };
  assert.deepEqual(parseSubmission(valid), valid);
  for (const field of ['applicantName', 'phone', 'location', 'studentName', 'birthDate', 'classType', 'classLanguage']) {
    assert.throws(() => parseSubmission({ ...valid, [field]: '' }), { status: 400 }, `required: ${field}`);
  }
  for (const field of ['interests', 'expectations']) assert.throws(() => parseSubmission({ ...valid, [field]: [] }), { status: 400 });
  assert.throws(() => parseSubmission({ ...valid, expectations: SURVEY_EXPECTATIONS.slice(0, 3) }), /최대 2개/);
  assert.throws(() => parseSubmission({ ...valid, personality: '기타' }), { status: 400 });
  assert.throws(() => parseSubmission({ ...valid, personality: '임의' }), { status: 400 });
  const text = inquiryText(parseSubmission(valid));
  for (let q = 1; q <= 8; q++) assert.ok(text.includes(`Q${q}.`));
  assert.match(text, /Q2\. 거주 국가 및 도시: 캐나다 토론토/);
  assert.match(text, /기타: 종이 조형/);
  assert.match(text, /Q6\. 평소 성향: 미기재/);
  assert.match(munifomUpdateBody(parseSubmission(valid)), /맞춤 로드맵 사전 설문지/);
});

test('munifom: roadmap stores all seven answers and reports failed answer storage', async () => {
  const { submitMunifom, parseSubmission, ROADMAP_INTERESTS, ROADMAP_EXPECTATIONS, CLASS_TYPES } = await import('../lib/munifom.js');
  const submission = parseSubmission({
    schemaVersion: 2, applicantName: '홍길동', phone: '+1 (415) 555-0100', location: '미국 LA',
    studentName: '김하늘', birthDate: '050317', classType: CLASS_TYPES[1], classLanguage: '영어',
    interests: [ROADMAP_INTERESTS[0], '기타'], interestsOther: '종이 조형',
    expectations: [ROADMAP_EXPECTATIONS[0], '기타'], expectationsOther: '전시 준비',
    personality: '기타', personalityOther: '꼼꼼한 편', preferredSchedule: '화요일 오후 5시',
    alternativeSchedule: '토요일 오후 2시', notes: '아이패드가 있어요.\n프로그램이 궁금합니다.',
  });
  let calls = [];
  let failedUpdates = 0;
  const fake = async (_url, init) => {
    const { query, variables } = JSON.parse(init.body);
    calls.push({ query, variables });
    if (query.includes('change_multiple') && failedUpdates-- > 0) {
      return new Response(JSON.stringify({ errors: [{ message: 'test write failure' }] }), { status: 200 });
    }
    const data = query.includes('items(ids') ? { items: [{ id: '2925229218', name: '문의폼', board: { id: '10' } }] }
      : query.includes('boards(ids') ? { boards: [{ id: '10', columns: [{ id: 'subitems', type: 'subtasks', settings_str: '{"boardIds":[11]}' }] }] }
      : query.includes('items_page_by_column_values') ? { items_page_by_column_values: { items: [] } }
      : query.includes('create_subitem') ? { create_subitem: { id: '20', board: { id: '11' } } }
      : query.includes('create_update') ? { create_update: { id: '30' } }
      : { change_multiple_column_values: { id: '20' } };
    return new Response(JSON.stringify({ data }), { status: 200 });
  };
  const result = await submitMunifom(submission, { token: 'local-test-token' }, fake);
  assert.equal(result.name, '문의폼 응답 · 홍길동');
  const values = JSON.parse(calls.find((c) => c.query.includes('change_multiple')).variables.v);
  assert.equal(values.text67, submission.phone);
  assert.equal(values.color_mkp67xev.label, '공식 홈페이지');
  for (const [key, value] of Object.entries(submission)) {
    if (key === 'schemaVersion') continue;
    for (const text of Array.isArray(value) ? value : [value]) assert.ok(values.text6.includes(text), `saved: ${key}`);
  }
  for (let q = 1; q <= 7; q++) assert.ok(values.text6.includes(`Q${q}.`));
  assert.ok(values.text6.includes('거주 지역 현지 시간'));
  // no 1차 match -> row under 문의폼 plus the same answers as a 말풍선 on it
  const rowUpdate = calls.find((c) => c.query.includes('create_update'));
  assert.equal(rowUpdate.variables.i, '20');
  for (let q = 1; q <= 7; q++) assert.ok(rowUpdate.variables.b.includes(`Q${q}.`));

  // A nonessential column error can still save the full answers in the fallback.
  calls = [];
  failedUpdates = 1;
  assert.equal((await submitMunifom(submission, { token: 'local-test-token' }, fake)).id, '20');
  const updates = calls.filter((c) => c.query.includes('change_multiple'));
  assert.equal(updates.length, 2);
  assert.equal(JSON.parse(updates[1].variables.v).text6, values.text6);

  // If both writes fail, never show the visitor a completed submission.
  failedUpdates = 2;
  await assert.rejects(submitMunifom(submission, { token: 'local-test-token' }, fake), { status: 502 });
});

