// MUNIFOM (https://veldyofficial-cloud.github.io/MUNIFOM/) intake.
// Each submission becomes one subitem under the "문의폼" item in the
// "AF 그룹 대기 리스트" group of the 🌐 AF DISTANCE FRIENDS board.
import { HttpError, json, readJSON, clientIp, rateLimit, kstDate } from './util.js';
import { mondayConfig, createClient } from './monday.js';

export const MUNIFOM_ORIGINS = ['https://veldyofficial-cloud.github.io'];
const DEFAULT_PARENT_ITEM = '2925229218'; // "문의폼" item (AF 그룹 대기 리스트)
const COLS = { contact: 'text67', date: 'date', inquiry: 'text6', channel: 'color_mkp67xev' };
const CHANNEL_LABEL = '공식 홈페이지';

export const INTERESTS = [
  '그림 그리기, 만들기 등 손으로 무언가 창작할 때',
  '자신만의 이야기나 세계관을 상상하고 말로 풀어낼 때',
  '게임, 애니메이션, 책 속 캐릭터와 스토리에 깊이 빠질 때',
  '새로운 디지털 기기나 툴을 호기심 있게 탐색할 때',
  '아직 뚜렷한 관심사를 찾는 중이에요 (탐색 단계)',
];
export const EXPECTATIONS = [
  '정답 찾기가 아닌, 스스로 생각하고 표현하는 주체적인 힘',
  '나만의 그림책 출간·캐릭터 창작 등 작지만 확실한 성취 경험(Momentum)',
  '전 세계 또래 친구들과 소통하며 시야를 넓히는 글로벌 커뮤니티 경험',
  "디지털 기기를 단순 소비가 아닌 '창작의 도구'로 다루는 습관",
];

export function corsHeaders(req) {
  const origin = req.headers.get('origin') || '';
  if (!MUNIFOM_ORIGINS.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

export function parseSubmission(b) {
  const phone = String(b?.phone ?? '').trim();
  if (!/^[+\d][\d\s()+-]{7,29}$/.test(phone)) throw new HttpError(400, '연락처를 확인해 주세요.');
  const interests = Array.isArray(b.interests) ? [...new Set(b.interests.map(String))] : [];
  if (!interests.length || interests.some((v) => !INTERESTS.includes(v))) throw new HttpError(400, '아이의 관심사를 다시 선택해 주세요.');
  const expectation = String(b.expectation ?? '');
  if (!EXPECTATIONS.includes(expectation)) throw new HttpError(400, '기대하시는 변화를 다시 선택해 주세요.');
  const notes = String(b.notes ?? '').trim().slice(0, 2000);
  return { phone, interests, expectation, notes };
}

export function inquiryText(s) {
  const lines = [`관심사: ${s.interests.join(' / ')}`, `기대하는 변화: ${s.expectation}`];
  if (s.notes) lines.push(`아이의 이야기·질문: ${s.notes.replace(/\s+/g, ' ')}`);
  return lines.join('\n');
}

const digits = (v) => String(v || '').replace(/\D/g, '');
// Best effort: name of the existing Distance lead with the same number (exactly one match).
async function existingLeadName(client, subBoardId, phone) {
  const d = digits(phone);
  const variants = [...new Set([phone, d, d.length === 11 ? `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}` : null].filter(Boolean))];
  const r = await client.gql(
    'query($b:ID!,$v:[String]!){ items_page_by_column_values(board_id:$b, limit:10, columns:[{column_id:"text67", column_values:$v}]){ items { id name parent_item { id } } } }',
    { b: String(subBoardId), v: variants },
  );
  const hits = (r.items_page_by_column_values?.items || []).filter((i) => String(i.parent_item?.id) !== String(DEFAULT_PARENT_ITEM));
  const names = [...new Set(hits.map((i) => i.name))];
  return names.length === 1 ? names[0] : '';
}

export async function submitMunifom(s, cfg = mondayConfig(), fetchImpl) {
  if (!cfg.token) throw new HttpError(503, '접수 서버 설정이 아직 끝나지 않았습니다.');
  const client = createClient(cfg, fetchImpl);
  const parentId = process.env.MONDAY_MUNIFOM_ITEM_ID || DEFAULT_PARENT_ITEM;
  let lead = '';
  try {
    const p = await client.items([parentId]);
    if (!p[0]) throw new Error('parent missing');
    const board = await client.boardInfo(p[0].board.id);
    const subBoard = await client.subitemBoardId(board);
    if (subBoard) lead = await existingLeadName(client, subBoard, s.phone).catch(() => '');
  } catch (e) {
    console.error('[munifom] parent lookup', e?.message || e);
    throw new HttpError(502, '접수 서버가 먼데이에 연결하지 못했습니다.');
  }
  const name = `문의폼 응답 · ${lead || s.phone}`;
  const sub = await client.createSubitem(parentId, name);
  const values = {
    [COLS.contact]: s.phone,
    [COLS.date]: { date: kstDate() },
    [COLS.inquiry]: inquiryText(s),
    [COLS.channel]: { label: CHANNEL_LABEL },
  };
  try {
    await client.updateColumns(sub.board.id, sub.id, values);
  } catch (e) {
    // Keep the row even if a column fails: write the answers as text at least.
    console.error('[munifom] columns', e?.message || e);
    await client.updateColumns(sub.board.id, sub.id, { [COLS.contact]: s.phone, [COLS.inquiry]: inquiryText(s) }).catch(() => {});
  }
  return { id: sub.id, name };
}

export async function handleMunifom(req) {
  const cors = corsHeaders(req);
  if (req.method === 'OPTIONS') return new Response(null, { status: cors['Access-Control-Allow-Origin'] ? 204 : 403, headers: cors });
  try {
    if (!cors['Access-Control-Allow-Origin']) throw new HttpError(403, '허용되지 않은 출처입니다.');
    rateLimit('munifom:' + clientIp(req), 5, 10 * 60e3);
    const s = parseSubmission(await readJSON(req, 16 * 1024));
    const r = await submitMunifom(s);
    return json({ ok: true, id: r.id }, 201, cors);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : e?.status === 429 ? 429 : 502;
    if (!(e instanceof HttpError)) console.error('[munifom]', e?.message || e);
    return json({ error: e instanceof HttpError ? e.message : '접수 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' }, status, cors);
  }
}
