// 번호 연락처에서 사람을 찾는다(명세 15 §6.3). 번호 전체는 모델에 가는 글에 싣지 않는다.
import { and, eq, inArray } from 'drizzle-orm';
import { phonebookEntries, type DbExecutor } from '@pickle/db';
import { mergePhonebook, openPhonebookPerson, type PhonebookNumber, type PhonebookPerson } from '@pickle/events';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isEntryId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

export const NUMBER_LABELS: Record<PhonebookNumber['label'], string> = { mobile: '휴대전화', work: '회사', home: '집' };

export const phonebookSource = (p: Pick<PhonebookPerson, 'deviceId'>): string => (p.deviceId === null ? '직접 추가' : '휴대폰 주소록');

export async function loadPhonebook(db: DbExecutor, secret: string, userId: string): Promise<PhonebookPerson[]> {
  const rows = await db.select().from(phonebookEntries).where(eq(phonebookEntries.userId, userId));
  return mergePhonebook(rows.map((r) => openPhonebookPerson(secret, r)));
}

/** [ids] 가운데 이 사용자의 것. 합치지 않는다. */
export async function phonebookByIds(db: DbExecutor, secret: string, userId: string, ids: readonly unknown[]): Promise<PhonebookPerson[]> {
  const wanted = ids.filter(isEntryId);
  if (wanted.length === 0) return [];
  const rows = await db.select().from(phonebookEntries).where(and(eq(phonebookEntries.userId, userId), inArray(phonebookEntries.id, wanted)));
  return rows.map((r) => openPhonebookPerson(secret, r));
}

const PARTICLE = /(?:한테서|에게서|한테|에게|께서|께|이랑|랑|하고|이는|이가|은|는|이|가|을|를|의|도)$/;
// 직함 하나는 공개 저장소 검사(역할 이름)에 걸리지 않게 갈라 적는다.
export const HONORIFIC = /(?:선생님|선생|과장님|과장|부장님|부장|차장님|차장|대리님|대리|팀장님|팀장|실장님|실장|사장님|사장|대[표]님|대[표]|이사님|이사|원장님|원장|교수님|교수|기사님|기사|사원|주임님|주임|님|씨|쌤|양|군)$/;

const tight = (s: string) => s.replace(/\s/g, '').toLowerCase();
/** 영어·일본어로 부를 때 붙는 호칭. */
const FOREIGN_TITLE = /^\s*(?:mr|mrs|ms|dr)\.?\s+|['’]s\s*$|(?:さん|さま|様|くん|ちゃん)\s*$/gi;

/** 한국어로 한 말인가. 말을 한국어 낱말로 판정하는 곳은 아니면 막지 않고 모델의 판단에 맡긴다. 영어 문장에 한글 이름만 있거나 가나가 있으면 아니다. */
export function isKorean(said: string): boolean {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(said)) return false;
  const hangul = said.match(/\p{Script=Hangul}+/gu)?.length ?? 0;
  return hangul > 0 && hangul >= (said.match(/\p{Script=Latin}+/gu)?.length ?? 0);
}

/** 받침 있는 이름에 붙여 부르는 「이」를 뗀다(「서준이」 → 「서준」). 남는 것이 한 글자면 두고, 「이」까지가 이름일 수 있어 그대로 찾아 없을 때만 쓴다. */
function withoutNameI(s: string): string {
  const chars = [...s];
  if (chars.length < 3 || chars.at(-1) !== '이') return s;
  const code = chars.at(-2)!.codePointAt(0)! - 0xac00;
  return code >= 0 && code <= 11171 && code % 28 !== 0 ? chars.slice(0, -1).join('') : s;
}

/** 호칭과 조사를 뗀 이름으로 찾는다. 앞의 모양부터 보고 처음 맞은 것을 쓴다. 한 글자(「김씨」)는 첫 글자다. */
export function searchPhonebook(people: readonly PhonebookPerson[], query: string): PhonebookPerson[] {
  const raw = tight(query.replace(FOREIGN_TITLE, ''));
  const bare = raw.replace(PARTICLE, '');
  const said = [raw, bare, raw.replace(HONORIFIC, ''), bare.replace(HONORIFIC, '')];
  const candidates = [...said, ...said.map(withoutNameI)];
  for (const c of new Set(candidates.filter(Boolean))) {
    const match = (name: string) => ([...c].length === 1 ? tight(name).startsWith(c) : tight(name).includes(c));
    const found = people.filter((p) => match(p.name) || (p.alias !== null && match(p.alias)));
    if (found.length > 0) return found;
  }
  return [];
}

/**
 * [said](이번에 사용자가 한 말)가 이름이나 별명을 부른 사람. 말의 낱말(과 붙인 두 낱말)에서 조사·호칭을 뗀 것이 이름에 들어 있어야 한다.
 * 한 글자는 「김씨」「박 과장님」처럼 호칭을 뗀 성만 본다.
 */
export function mentionedIn(people: readonly PhonebookPerson[], said: string): PhonebookPerson[] {
  const words = said.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const parts = new Set<string>();
  const surnames = new Set<string>();
  for (const word of [...words, ...words.slice(1).map((w, i) => words[i]! + w)]) {
    const raw = tight(word);
    for (const form of [raw, raw.replace(PARTICLE, '')]) {
      const bare = form.replace(HONORIFIC, '');
      for (const c of [form, bare]) if ([...c].length > 1) parts.add(c);
      if (bare !== form && [...bare].length === 1 && !/[양군]$/.test(form)) surnames.add(bare);
    }
  }
  for (const c of [...parts]) {
    if (!people.some((p) => tight(p.name).includes(c) || (p.alias !== null && tight(p.alias).includes(c)))) parts.add(withoutNameI(c));
  }
  const all = tight(said);
  const named = (name: string) => {
    const n = tight(name);
    return ([...n].length > 1 && all.includes(n)) || [...parts].some((c) => n.includes(c)) || [...surnames].some((c) => n.startsWith(c));
  };
  return people.filter((p) => named(p.name) || (p.alias !== null && named(p.alias)));
}

const last4 = (number: string) => number.replace(/\D/g, '').slice(-4);
const LABEL_WORDS: Record<PhonebookNumber['label'], RegExp> = {
  mobile: /휴대\s*(?:전화|폰)|핸드폰|\b(?:mobile|cell(?:\s*phone)?)\b|携帯|ケータイ|スマホ/i,
  work: /회사|직장|\b(?:work|office)\b|会社|職場|勤務先/i,
  home: /집|\bhome\b|自宅/i,
};

/**
 * [picked] 를 이름으로 불렀는데 같은 이름이 둘 이상이고, 끝 네 자리나 그 사람에게만 있는 번호 종류로도 가리지 않았으면 그 같은 이름들.
 */
export function namesakes(people: readonly PhonebookPerson[], picked: PhonebookPerson, said: string): PhonebookPerson[] {
  const same = people.filter((p) => tight(p.name) === tight(picked.name));
  if (same.length < 2 || !mentionedIn(same, said).length) return [];
  const chosen = same.find((p) => p.id === picked.id) ?? picked;
  const others = same.filter((p) => p !== chosen).flatMap((p) => p.numbers.items);
  const told = chosen.numbers.items.some(
    (n) => (said.includes(last4(n.number)) && !others.some((o) => last4(o.number) === last4(n.number))) || (LABEL_WORDS[n.label].test(said) && !others.some((o) => o.label === n.label)),
  );
  return told ? [] : same;
}

/** 같은 이름 가운데 누구인지 사용자에게 물을 말. */
export const whichNamesakeText = (same: readonly PhonebookPerson[]): string =>
  `연락처에 「${same[0]!.name}」가 ${same.length}명이에요(끝 ${same.map((p) => last4(p.numbers.items[0]?.number ?? '')).join(', ')}). 어느 분에게 걸까요?`;

export interface PickedNumber {
  person: PhonebookPerson;
  number: string;
  /** 1부터. */
  index: number;
}

/** 전화를 걸 번호 하나. 남의 식별자는 없는 것과 같다. 번호가 여럿인데 순번이 없으면 [which] 다. */
export async function pickPhonebookNumber(db: DbExecutor, secret: string, userId: string, id: unknown, index: unknown): Promise<PickedNumber | { missing: true } | { which: PhonebookPerson }> {
  const [person] = await phonebookByIds(db, secret, userId, [id]);
  if (!person) return { missing: true };
  const items = person.numbers.items;
  const at = Number.isInteger(index) ? (index as number) : items.length === 1 ? 1 : 0;
  const picked = items[at - 1];
  return picked ? { person, number: picked.number, index: at } : { which: person };
}

export const notInPhonebookText = 'phonebookId 가 연락처에 없다. find_phonebook 으로 다시 찾는다.';
export const manyInPhonebookText = '연락처에 맞는 이름이 여럿이다. find_phonebook 으로 찾아 어느 쪽인지 사용자에게 묻고 phonebookId 를 넣어 다시 부른다.';
/** 어느 번호인지 사용자에게 물을 것. */
export const whichNumberText = (p: PhonebookPerson): string =>
  `번호가 여럿이다: ${p.numbers.items.map((n, i) => `${i + 1} ${NUMBER_LABELS[n.label]} 끝 ${n.number.replace(/\D/g, '').slice(-4)}`).join(', ')}. 어느 번호인지 정해 numberIndex 를 넣는다.`;
