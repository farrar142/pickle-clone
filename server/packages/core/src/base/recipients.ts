// 피클 연락처와 번호 연락처를 사람 단위로 모아 말 전하기의 받는 사람을 가린다(명세 17 §7). 번호 인증을 켠 서버만 쓴다.
import { eq } from 'drizzle-orm';
import { JA_HONORIFICS, PARTICLES } from '@pickle/agent';
import { verifiedPhones, type Db } from '@pickle/db';
import { contactNames, safeName, samePersonKey, type PhonebookPerson } from '@pickle/events';
import { HONORIFIC, isKorean, loadPhonebook, phonebookByIds, searchPhonebook } from './phonebook.js';

export interface Person {
  /** 피클 연락처면 그 id. 없으면 피클 사용자로 보이지 않는 번호 연락처다. */
  contactId?: string;
  book?: PhonebookPerson;
  /** 주인이 부를 수 있는 이름. */
  called: string[];
  /** 모델에 주는 이름. */
  label: string;
}

export async function loadPeople(db: Db, secret: string, userId: string): Promise<Person[]> {
  const out: Person[] = [];
  const linked = new Set<string>();
  for (const [contactId, c] of await contactNames(db, userId, secret)) {
    const entries = await phonebookByIds(db, secret, userId, c.entryIds);
    for (const e of entries) linked.add(samePersonKey(e));
    out.push({ contactId, label: c.label, called: c.called, ...(entries[0] ? { book: entries[0] } : {}) });
  }
  for (const p of await loadPhonebook(db, secret, userId)) {
    if (!linked.has(samePersonKey(p))) out.push({ book: p, label: safeName(p.name, p.id), called: [p.name, ...(p.alias ? [p.alias] : [])] });
  }
  return out;
}

/** 이름·별명·호칭을 뗀 이름으로 찾는다(`searchPhonebook` 과 같은 규칙). */
export function searchPeople(people: readonly Person[], query: string): Person[] {
  const rows = people.flatMap((p, i) => p.called.map((name) => ({ id: String(i), name, alias: null, deviceId: null, numbers: { region: null, items: [] } })));
  return [...new Set(searchPhonebook(rows, query).map((r) => Number(r.id)))].sort((a, b) => a - b).map((i) => people[i]!);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WORD = '[가-힣A-Za-z0-9]';
const TITLE = HONORIFIC.source.replace(/\$$/, '');
/** 일본어에서 이름 뒤에 이것이 오면 말의 내용에 나온 사람이다(「田中さんが」「田中の家」). */
const JA_CONTENT = `${JA_HONORIFICS}?(?:が|は|も|を|の(?!ピクル))`;
/** 받는 사람 자리(한국어·일본어): 이름 뒤에 호칭과 「피클」이 올 수 있고 조사·존칭이 붙는다. */
const AFTER = `(?!${JA_CONTENT})(?=(?:\\s?${TITLE})?(?:\\s?피클|のピクル)?${PARTICLES})`;
const PICKLE_CALLED = /피클\s?(?:한테|에게|께)|['’]s\s+Pickle\b|のピクル/i;
/** 영어에서 받는 사람 자리를 여는 말. 말이나 문장의 처음에 있어야 한다. */
const EN_ASK = "(?:^|[.!?]\\s)\\s*(?:(?:please|can you|could you|hey),?\\s+)*(?:tell|ask|message|ping|remind|notify|let)\\s+";
/** 이름이 여기서 끝났다고 볼 수 있는 것. 그 밖의 낱말이 오면 다른 이름(「John Brown」)일 수 있어 가리지 않는다. */
const EN_END = "(?=\\s*(?:$|[.,!?:;])|(?:['’]s)?\\s+Pickle\\b|\\s+(?:I|that|to|if|whether|about|the|my|our|we|he|she|they|it|when|where|what|how|why|know|hi|hello|thanks|happy|not)\\b)";

function spans(text: string, form: string): Array<[number, number]> {
  if (text.trim().replace(/[.!?~。！？]+$/, '') === form) return [[0, text.length]];
  const at = (pattern: string, flags: string) => [...text.matchAll(new RegExp(pattern, flags))].map((m): [number, number] => {
    const start = m.index + m[0].length - form.length;
    return [start, start + form.length];
  });
  return [...at(`(?<!${WORD})${escape(form)}${AFTER}`, 'gu'), ...at(`${EN_ASK}${escape(form)}${EN_END}`, 'giu')];
}

/** 말에 이름이 받는 사람 자리로 적힌 사람들. 더 긴 이름 안에만 있는 것(「민수 엄마」의 「엄마」)은 뺀다. */
function namedIn(people: readonly Person[], text: string): Person[] {
  const hits = people.map((p) => {
    const forms = new Set(p.called.flatMap((n) => [n, n.replace(HONORIFIC, '').trim()]).filter((n, i) => i % 2 === 0 || [...n].length > 1));
    return { p, at: [...forms].filter(Boolean).flatMap((f) => spans(text, f)) };
  });
  const all = hits.flatMap((h) => h.at);
  const inside = ([a, b]: [number, number]) => all.some(([x, y]) => x <= a && b <= y && y - x > b - a);
  return hits.filter((h) => h.at.some((s) => !inside(s))).map((h) => h.p);
}

/**
 * 한국어가 아닌 말에 [name] 이 받는 사람으로 적혔을 수 있는가. 「Tell …」로 시작하면 바로 뒤(호칭 하나까지)여야 하고,
 * 일본어에서는 내용의 사람으로 적힌 것을 뺀다. 그 밖의 말은 자리를 가리지 못해 이름이 있으면 된다.
 */
function mentionedAsRecipient(text: string, name: string): boolean {
  const word = `(?<![A-Za-z0-9])${escape(name)}(?![A-Za-z0-9])`;
  if (new RegExp(EN_ASK, 'iu').test(text)) return new RegExp(`${EN_ASK}(?:(?:my|the|manager|mr\\.?|ms\\.?|mrs\\.?|dr\\.?)\\s+)?${word}`, 'iu').test(text);
  return new RegExp(`${word}(?!${JA_CONTENT})`, 'iu').test(text);
}

/** `find_phonebook` 에 준 이름이 말의 받는 사람 자리에 있을 때 그 이름에 맞는 사람들. */
function soughtIn(people: readonly Person[], sought: readonly string[], text: string): Person[] {
  const found = new Set<Person>();
  for (const query of sought) {
    const core = query.trim().replace(/(?:이한테|한테|에게|께)$/, '').replace(/\s?피클$/, '');
    if (!core) continue;
    const there = isKorean(text) ? spans(text, core).length > 0 : [...core].length > 1 && mentionedAsRecipient(text, core);
    if (there) for (const p of searchPeople(people, core)) found.add(p);
  }
  return [...found];
}

/**
 * [contactId] 에게 보내도 되는가. 이번 말부터 보고, 아무도 부르지 않았으면 바로 앞 말을 본다.
 * 여럿이 맞으면 뒤 4자를 말한 때만 통과한다.
 */
export function pickRecipient(people: readonly Person[], o: { contactId: string; said: readonly string[]; sought: readonly string[] }): { ok: true } | { ok: false; many?: Person[] } {
  for (const text of o.said.filter(Boolean)) {
    let hits = namedIn(people, text);
    if (hits.length === 0) hits = soughtIn(people, o.sought, text);
    // 「{이름} 피클한테」는 피클 연락처만 가리킨다.
    if (PICKLE_CALLED.test(text) && hits.some((p) => p.contactId)) hits = hits.filter((p) => p.contactId);
    if (hits.length === 0) continue;
    const chosen = hits.some((p) => p.contactId === o.contactId);
    if (chosen && (hits.length === 1 || o.said.some((s) => s.includes(o.contactId.slice(-4))))) return { ok: true };
    return { ok: false, ...(hits.length > 1 ? { many: hits } : {}) };
  }
  return { ok: false };
}

export const NOT_CALLED_TEXT =
  '사용자가 부른 이름이 이 사람이 맞는지 확인되지 않아 보내지 않았다. find_phonebook 에 사용자가 부른 말을 그대로 넣어 찾고, 한 사람이면 그 contactId 로 다시 부른다. 아니면 누구에게 전할지 되묻는다.';

export function whichPersonText(many: readonly Person[]): string {
  const list = many.map((p) => `「${p.label}」${p.contactId ? `(뒤 4자 ${p.contactId.slice(-4)})` : '(피클 연락처 아님)'}`).join(', ');
  return `부른 이름에 맞는 사람이 여럿이라 보내지 않았다. 고르지 말고 누구인지 사용자에게 묻는다: ${list}`;
}

/** 번호 인증을 켠 서버의 안내문(명세 17 §7·§10). 번호는 싣지 않는다. */
export async function identityGuide(db: Db, userId: string): Promise<string> {
  const [mine] = await db.select({ discoverable: verifiedPhones.discoverable }).from(verifiedPhones).where(eq(verifiedPhones.userId, userId));
  return [
    mine
      ? `사용자는 자기 번호를 인증했고 번호로 찾기는 ${mine.discoverable ? '켜' : '꺼'}져 있다.`
      : '사용자는 아직 번호를 인증하지 않았다. 피클 쓰는 사람을 번호로 찾으려면 인증하라고 말하고 open_screen 의 phone 을 올린다.',
    '말 전하기·묻기의 상대를 부른 말이 연락처 목록의 이름과 다르면 find_phonebook 에 부른 말을 그대로 넣어 찾는다. 결과에 contactId 가 있으면 피클 사용자이고 말 전하기·묻기는 talk_to_contact 로 한다. 전화해 달라고 했을 때만 전화한다. 여럿이 맞으면 고르지 말고 묻는다.',
    'contactId 가 없는 사람은 피클 사용자로 보이지 않는다: 전해 달라고 하면 전화를 걸고, 「피클한테」라고 했으면 「{이름} 님은 피클 사용자로 보이지 않아요. 전화할까요?」라고 묻는다. 「피클 써?」에는 contactId 가 있으면 「네, 피클을 써요」, 없으면 「연락처에서는 피클 사용자로 보이지 않아요」라고 답한다. 누가 피클을 쓰는지 물으면 이름을 말하고 open_screen 의 contacts 를 올린다.',
    '번호를 적어 주며 피클을 쓰는지 물으면 번호로 조회하지 않는다고 말하고 open_screen 의 contact_add 를 올린다. 지웠던 사람을 다시 추가해 달라는 것도 contact_add 다(추가하면 다시 이어진다).',
    '전화번호와 인증 코드는 받지도 말하지도 넣지도 않는다. 인증·번호 바꾸기·번호로 찾기 끄기는 open_screen 의 phone, 주소록 다시 읽기·끊기는 phonebook 을 올린다. 남의 번호로는 인증할 수 없고 코드를 대신 보내지 않는다.',
    '인증은 010 번호만 되고 계정에 남는다. 번호를 바꾸거나 지워도 생긴 피클 연락처는 남는다. 전화에 알려 주는 번호를 따로 둘 수 없다.',
    '다른 계정에 있는 번호라고 하면 옛 계정에서 지우거나 서버 관리자에게 풀어 달라고 한다. 발송 상한에 걸리면 나중에 다시 한다.',
    '피클 표시가 안 뜨는 까닭 후보는 상대가 인증하지 않음·찾기를 끔·번호가 다름, 내가 인증하지 않음, 주소록을 다시 읽지 않음이다. 어느 것인지나 상대가 피클을 안 쓰는지는 단정하지 않는다. open_screen 의 phonebook 을 올린다.',
    '상대가 저장된 이름이 아닌 어떤 이름을 쓰는지, 상대가 나를 번호로 찾았는지는 모른다. 상대의 가입 알림, 시간을 정한 찾기 끄기, 사람별 찾기 끄기, 사용자 대신 문자 보내기, 용건에 첨부 넣기는 못 한다. 예약 작업으로 흉내 내지 않는다.',
    '번호로 찾기를 꺼도 이미 생긴 연락처에는 효과가 없다. 막으려면 차단한다. 연락처에 없는 사람은 그 사람의 말이 온 「추가 대화」에서 차단한다. 차단을 풀어도 다시 추가해야 말이 간다.',
    '불러온 사람의 번호는 휴대폰에서 고치면 앱이 다시 읽고, 앞 피클 연결은 남는다. 주소록을 끊으면 손대지 않은 자동 추가 연락처는 지워지고 손댄 것과 대화는 남는다.',
    '「이 사람이 내가 아는 사람이 아니다」는 open_screen 의 contact 를 올려 「이 사람이 아니에요」를 안내한다. 공개 범위 기본값은 새로 들어오는 사람에게만이고 이미 있는 사람은 sharing 의 「옮기기」로 바꾼다. 번호를 지운 뒤 걸어 둔 전화는 번호를 알리지 않고 건다.',
  ].join(' ');
}
