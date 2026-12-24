// MUNIFOM (https://veldyofficial-cloud.github.io/MUNIFOM/) intake.
// Answers are posted as an update (말풍선) on the student's 1차 (/consult) subitem,
// found by phone number. Without a match they become a subitem under the "문의폼" item
// in the "AF 그룹 대기 리스트" group of the 🌐 AF DISTANCE FRIENDS board (with the same update).
import { HttpError, json, readJSON, clientIp, rateLimit, kstDate, str } from './util.js';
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

// Keep the original choices above for visitors who still have the old form open.
export const ROADMAP_INTERESTS = [
  '그림 그리기, 만들기 등 시각적인 표현 활동',
  '캐릭터 창작, 스토리 구성, 글쓰기 등 창의적인 표현 활동',
  '게임, 애니메이션, 웹툰 등 디지털 콘텐츠에 대한 관심',
  '컴퓨터, 태블릿, 디자인 프로그램 등 디지털 도구 활용',
  '학교 과제, 발표 자료 제작 등 다양한 프로젝트 활동',
  '아직 구체적인 관심 분야를 탐색하는 단계입니다.',
  '기타',
];
export const ROADMAP_EXPECTATIONS = [
  '창의적 사고와 자기표현 능력 — 스스로 아이디어를 기획하고 자신만의 방식으로 표현하는 것',
  '창작 결과물과 성취 경험 — 나만의 그림책 출간, 캐릭터 디자인 등 작품을 완성하는 것',
  '디지털 창작 역량 — 디지털 기기를 단순한 소비 수단이 아닌 창작 도구로 활용하는 것',
  '관심 분야와 잠재력 발견 — 다양한 창작 활동을 통해 자신의 적성과 강점을 발견하는 것',
  '전문적인 디자인 역량 — 디자인의 기초부터 체계적으로 배우고 실력을 발전시키는 것',
  '학업에 필요한 실용적인 디자인 기술 — 학교 과제, 발표, 프로젝트 등에 디자인 능력을 활용하는 것',
  '아직 잘 모르겠어요. 상담을 통해 함께 알아보고 싶어요.',
  '기타',
];
export const CLASS_TYPES = [
  'PC 디자인 수업 (Laptop / Desktop)',
  '태블릿 드로잉 수업 (iPad / Galaxy Tab)',
  '상담 후 결정',
];
export const CLASS_LANGUAGES = ['한국어', '영어', '한국어/영어 모두 가능', '상담 후 결정'];
export const PERSONALITIES = [
  '차분하고 신중한 편입니다.',
  '활발하고 자기표현에 적극적인 편입니다.',
  '처음에는 낯을 가리지만 익숙해지면 활발해지는 편입니다.',
  '기타',
];

// Current form (schemaVersion 3). The v2 lists above stay for visitors who still have the previous form open.
export const SURVEY_INTERESTS = [
  '그림 그리기, 만들기 등 시각적인 표현 활동',
  '스토리 구성, 글쓰기 등 창의적인 표현 활동',
  '게임, 애니메이션 등 디지털 콘텐츠에 대한 관심',
  '컴퓨터, 태블릿 등 디지털 도구 활용',
  '학교 과제, 발표 자료 제작 등 프로젝트 활동',
  '기타',
];
export const SURVEY_EXPECTATIONS = [
  '스스로 생각하고 표현하는 창의력 향상',
  '그림책 출간 등 작품 완성을 통한 성취 경험',
  '디지털 기기의 창의적 활용 능력',
  '체계적이고 전문적인 디자인 실력 향상',
  '학교 과제 및 프로젝트에 활용할 수 있는 디지털 실무 역량',
  '기타',
];
export const SURVEY_LANGUAGES = ['한국어', '영어', '상담 후 결정'];

function selectOne(value, options, message) {
  if (!options.includes(value)) throw new HttpError(400, message);
  return value;
}

function selectMany(value, options, max, message) {
  if (!Array.isArray(value) || !value.length || value.length > max || value.some((v) => !options.includes(v))) {
    throw new HttpError(400, message);
  }
  return [...new Set(value)];
}

function birthDate(value) {
  if (typeof value !== 'string' || !/^\d{6}$/.test(value)) throw new HttpError(400, '생년월일을 6자리 숫자로 입력해 주세요.');
  const year = 2000 + Number(value.slice(0, 2));
  const month = Number(value.slice(2, 4));
  const day = Number(value.slice(4, 6));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new HttpError(400, '생년월일을 확인해 주세요.');
  }
  return value;
}

function parseContact(b) {
  const applicantName = str(b.applicantName, 80, { required: true, field: '신청자 성함' });
  const phone = str(b.phone, 30, { required: true, field: '연락처' });
  const phoneDigits = phone.replace(/\D/g, '');
  if (!/^\+?\d[\d ()-]*$/.test(phone) || phoneDigits.length < 7 || phoneDigits.length > 15) {
    throw new HttpError(400, '국가번호를 포함한 연락처를 확인해 주세요.');
  }
  return { applicantName, phone };
}

function parseSurveySubmission(b) {
  const { applicantName, phone } = parseContact(b);
  const location = str(b.location, 160, { required: true, field: '거주 국가 및 도시' });
  const studentName = str(b.studentName, 80, { required: true, field: '수강생 이름' });
  const dob = birthDate(b.birthDate);
  const interests = selectMany(b.interests, SURVEY_INTERESTS, SURVEY_INTERESTS.length, '관심 활동을 하나 이상 선택해 주세요.');
  const interestsOther = interests.includes('기타') ? str(b.interestsOther, 300, { required: true, field: '기타 관심 활동' }) : '';
  const expectations = selectMany(b.expectations, SURVEY_EXPECTATIONS, 2, '기대하는 변화를 1개 이상, 최대 2개까지 선택해 주세요.');
  const expectationsOther = expectations.includes('기타') ? str(b.expectationsOther, 300, { required: true, field: '기타 기대하는 변화' }) : '';
  const personality = b.personality ? selectOne(b.personality, PERSONALITIES, '수강생의 평소 성향을 다시 선택해 주세요.') : '';
  const personalityOther = personality === '기타' ? str(b.personalityOther, 300, { required: true, field: '기타 성향' }) : '';
  const classType = selectOne(b.classType, CLASS_TYPES, '희망 수업 방식을 선택해 주세요.');
  const classLanguage = selectOne(b.classLanguage, SURVEY_LANGUAGES, '희망 수업 언어를 선택해 주세요.');
  const notes = str(b.notes, 2000, { field: '전달 사항 및 질문' });
  return {
    schemaVersion: 3, applicantName, phone, location, studentName, birthDate: dob,
    interests, interestsOther, expectations, expectationsOther, personality, personalityOther,
    classType, classLanguage, notes,
  };
}

function parseRoadmapSubmission(b) {
  const { applicantName, phone } = parseContact(b);
  const location = str(b.location, 160, { field: '거주 국가 및 도시' }); // no longer asked (1차 form asks for the area)
  const studentName = str(b.studentName, 80, { required: true, field: '수강생 이름' });
  const dob = birthDate(b.birthDate);
  const classType = selectOne(b.classType, CLASS_TYPES, '희망 수업 방식을 선택해 주세요.');
  const classLanguage = selectOne(b.classLanguage, CLASS_LANGUAGES, '희망 수업 언어를 선택해 주세요.');
  const interests = selectMany(b.interests, ROADMAP_INTERESTS, ROADMAP_INTERESTS.length, '관심 활동을 하나 이상 선택해 주세요.');
  const interestsOther = interests.includes('기타') ? str(b.interestsOther, 300, { required: true, field: '기타 관심 활동' }) : '';
  const expectations = selectMany(b.expectations, ROADMAP_EXPECTATIONS, 2, '기대하는 성과를 1개 이상, 최대 2개까지 선택해 주세요.');
  const expectationsOther = expectations.includes('기타') ? str(b.expectationsOther, 300, { required: true, field: '기타 기대 성과' }) : '';
  const personality = selectOne(b.personality, PERSONALITIES, '수강생의 평소 성향을 선택해 주세요.');
  const personalityOther = personality === '기타' ? str(b.personalityOther, 300, { required: true, field: '기타 성향' }) : '';
  const preferredSchedule = str(b.preferredSchedule, 300, { required: true, field: '희망 요일 및 시간' });
  const alternativeSchedule = str(b.alternativeSchedule, 300, { field: '그 외 가능한 일정' });
  const notes = str(b.notes, 2000, { field: '전달 사항 및 질문' });
  return {
    schemaVersion: 2, applicantName, phone, location, studentName, birthDate: dob,
    classType, classLanguage, interests, interestsOther, expectations, expectationsOther,
    personality, personalityOther, preferredSchedule, alternativeSchedule, notes,
  };
}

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
  if (b?.schemaVersion === 3) return parseSurveySubmission(b);
  if (b?.schemaVersion === 2) return parseRoadmapSubmission(b);
  if (b?.schemaVersion !== undefined && b.schemaVersion !== 1) throw new HttpError(400, '설문 페이지를 새로고침한 뒤 다시 작성해 주세요.');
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
  const selections = (values, other) => values.map((v) => v === '기타' ? `기타: ${other}` : v).join(' / ');
  if (s.schemaVersion === 3) {
    return [
      '[맞춤 로드맵 사전 설문지]',
      `Q1. 신청자 성함: ${s.applicantName}`,
      `연락처: ${s.phone}`,
      `Q2. 거주 국가 및 도시: ${s.location}`,
      `Q3. 수강생 이름: ${s.studentName}`,
      `생년월일: ${s.birthDate}`,
      `Q4. 관심 활동: ${selections(s.interests, s.interestsOther)}`,
      `Q5. 기대하는 변화: ${selections(s.expectations, s.expectationsOther)}`,
      `Q6. 평소 성향: ${s.personality ? selections([s.personality], s.personalityOther) : '미기재'}`,
      `Q7. 희망 수업 방식: ${s.classType}`,
      `희망 수업 언어: ${s.classLanguage}`,
      `Q8. 전달 사항 및 질문: ${s.notes || '미기재'}`,
    ].join('\n');
  }
  if (s.schemaVersion === 2) {
    return [
      '[맞춤 로드맵 사전 설문지]',
      `Q1. 신청자 성함: ${s.applicantName}`,
      `연락처: ${s.phone}`,
      ...(s.location ? [`거주 국가 및 도시: ${s.location}`] : []),
      `Q2. 수강생 이름: ${s.studentName}`,
      `생년월일: ${s.birthDate}`,
      `희망 수업 방식: ${s.classType}`,
      `희망 수업 언어: ${s.classLanguage}`,
      `Q3. 관심 활동: ${selections(s.interests, s.interestsOther)}`,
      `Q4. 기대하는 성과: ${selections(s.expectations, s.expectationsOther)}`,
      `Q5. 평소 성향: ${s.personality === '기타' ? `기타: ${s.personalityOther}` : s.personality}`,
      `Q6. 희망 요일 및 시간 (거주 지역 현지 시간): ${s.preferredSchedule}`,
      `그 외 가능한 일정 (현지 시간): ${s.alternativeSchedule || '미기재'}`,
      `Q7. 전달 사항 및 질문: ${s.notes || '미기재'}`,
    ].join('\n');
  }
  const lines = [`관심사: ${s.interests.join(' / ')}`, `기대하는 변화: ${s.expectation}`];
  if (s.notes) lines.push(`아이의 이야기·질문: ${s.notes.replace(/\s+/g, ' ')}`);
  return lines.join('\n');
}

const digits = (v) => String(v || '').replace(/\D/g, '');
const escHtml = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const kstStamp = () => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23' }).format(new Date());

// Every way the 1차 (/consult) subitem may have written the same number in its CONTACT column.
export function phoneVariants(phone) {
  const raw = String(phone || '').trim();
  let d = digits(raw);
  if (raw.startsWith('+') || d.startsWith('00')) {
    if (d.startsWith('00')) d = d.slice(2);
    if (d.startsWith('82')) d = '0' + d.slice(2).replace(/^0/, '');
  }
  const out = [raw, d];
  if (d.startsWith('0') && d.length === 11) out.push(`${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`);
  if (d.startsWith('0') && d.length === 10) out.push(`${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`);
  if (!d.startsWith('0')) for (let k = 1; k <= 3; k++) out.push(`+${d.slice(0, k)} ${d.slice(k)}`);
  return [...new Set(out.filter(Boolean))];
}

// Digits only, Korean numbers in their domestic form (+82 10-… → 010…).
function canonicalPhone(value) {
  let d = digits(value);
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('82') && d.length >= 11) d = '0' + d.slice(2).replace(/^0/, '');
  return d;
}

// The CONTACT column holds "number" or "number / 카카오톡 ID·이메일", with or without hyphens,
// so numbers are compared by digits. 2: same number. 1: same number, but the survey answer has no country code.
export function phoneMatch(contact, phone) {
  const stored = String(contact || '').split(' / ')[0].trim();
  if (!/^\+?\d[\d\s().-]*$/.test(stored)) return 0; // 카톡 ID, 이메일
  const a = canonicalPhone(stored);
  const b = canonicalPhone(phone);
  if (a.length < 7 || b.length < 7) return 0;
  if (a === b) return 2;
  const local = b.replace(/^0/, '');
  return stored.startsWith('+') && !String(phone).trim().startsWith('+') && local.length >= 9 && a.endsWith(local) ? 1 : 0;
}

// The 1차 consultation subitem with the same number (newest one if the family applied twice).
async function findConsultSubitem(client, subBoardId, phone) {
  const isConsult = (i) => String(i.parent_item?.id) !== String(process.env.MONDAY_MUNIFOM_ITEM_ID || DEFAULT_PARENT_ITEM);
  const newest = (list) => list.sort((a, b) => Number(b.id) - Number(a.id))[0] || null;
  // Narrow down by the last four digits (hyphens may fall anywhere between them), then compare whole numbers.
  const [w, x, y, z] = digits(phone).slice(-4);
  const tails = [`${w}${x}${y}${z}`, `${w}${x}-${y}${z}`, `${w}-${x}${y}${z}`, `${w}${x}${y}-${z}`];
  try {
    const r = await client.gql(
      'query($b:[ID!],$q:ItemsQuery){ boards(ids:$b){ items_page(limit:500, query_params:$q){ items { id name parent_item { id } column_values(ids:["text67"]){ text } } } } }',
      { b: [String(subBoardId)], q: { operator: 'or', rules: tails.map((t) => ({ column_id: COLS.contact, compare_value: t, operator: 'contains_text' })) } },
    );
    const items = (r.boards?.[0]?.items_page?.items || []).filter(isConsult)
      .map((i) => ({ ...i, score: phoneMatch(i.column_values?.[0]?.text, phone) }));
    const same = items.filter((i) => i.score === 2);
    if (same.length) return newest(same);
    const local = items.filter((i) => i.score === 1);
    if (local.length === 1) return local[0]; // several countries could share it: do not guess
  } catch (e) {
    console.error('[munifom] contact search', e?.message || e);
  }
  const r = await client.gql(
    'query($b:ID!,$v:[String]!){ items_page_by_column_values(board_id:$b, limit:20, columns:[{column_id:"text67", column_values:$v}]){ items { id name parent_item { id } } } }',
    { b: String(subBoardId), v: phoneVariants(phone) },
  );
  return newest((r.items_page_by_column_values?.items || []).filter(isConsult));
}

// Body of the 말풍선 with all survey answers.
export function munifomUpdateBody(s) {
  const [title, ...rows] = inquiryText(s).split('\n');
  const roadmap = s.schemaVersion >= 2;
  const head = roadmap ? '2차 설문 응답 · 맞춤 로드맵 사전 설문지' : '2차 설문 응답';
  const body = (roadmap ? rows : [title, ...rows]).map((line, i) => {
    const k = line.indexOf(': ');
    const html = k > 0 ? `<strong>${escHtml(line.slice(0, k))}</strong>: ${escHtml(line.slice(k + 2))}` : escHtml(line);
    // A blank line before each question (Q2…Q8) so the answers read as separate blocks.
    return (i > 0 && /^Q\d+\./.test(line) ? '<br>' : '') + html;
  }).join('<br>');
  return `<p><strong>${head}</strong><br>${escHtml(kstStamp())}</p><p>${body}</p>`;
}

export async function submitMunifom(s, cfg = mondayConfig(), fetchImpl) {
  if (!cfg.token) throw new HttpError(503, '접수 서버 설정이 아직 끝나지 않았습니다.');
  const client = createClient(cfg, fetchImpl);
  const parentId = process.env.MONDAY_MUNIFOM_ITEM_ID || DEFAULT_PARENT_ITEM;
  let match = null;
  try {
    const p = await client.items([parentId]);
    if (!p[0]) throw new Error('parent missing');
    const board = await client.boardInfo(p[0].board.id);
    const subBoard = await client.subitemBoardId(board);
    if (subBoard) match = await findConsultSubitem(client, subBoard, s.phone).catch((e) => { console.error('[munifom] consult lookup', e?.message || e); return null; });
  } catch (e) {
    console.error('[munifom] parent lookup', e?.message || e);
    throw new HttpError(502, '접수 서버가 먼데이에 연결하지 못했습니다.');
  }
  const update = munifomUpdateBody(s);

  // 1) The family already applied through 1차: answers go to that student's 말풍선.
  if (match) {
    try {
      await client.createUpdate(match.id, update);
      return { id: match.id, name: match.name, matched: true };
    } catch (e) {
      console.error('[munifom] update on matched subitem', e?.message || e);
    }
  }

  // 2) No 1차 subitem found: keep the answers as a row under "문의폼", with the same 말풍선.
  const name = `문의폼 응답 · ${s.applicantName || s.phone}`;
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
    try {
      await client.updateColumns(sub.board.id, sub.id, { [COLS.contact]: s.phone, [COLS.inquiry]: inquiryText(s) });
    } catch {
      throw new HttpError(502, '신청 내용을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    }
  }
  try { await client.createUpdate(sub.id, update); } catch (e) { console.error('[munifom] update', e?.message || e); }
  return { id: sub.id, name, matched: false };
}

export async function handleMunifom(req) {
  const cors = corsHeaders(req);
  if (req.method === 'OPTIONS') return new Response(null, { status: cors['Access-Control-Allow-Origin'] ? 204 : 403, headers: cors });
  try {
    if (!cors['Access-Control-Allow-Origin']) throw new HttpError(403, '허용되지 않은 출처입니다.');
    rateLimit('munifom:' + clientIp(req), 5, 10 * 60e3);
    const s = parseSubmission(await readJSON(req, 32 * 1024));
    const r = await submitMunifom(s);
    return json({ ok: true, id: r.id }, 201, cors);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : e?.status === 429 ? 429 : 502;
    if (!(e instanceof HttpError)) console.error('[munifom]', e?.message || e);
    return json({ error: e instanceof HttpError ? e.message : '접수 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' }, status, cors);
  }
}

