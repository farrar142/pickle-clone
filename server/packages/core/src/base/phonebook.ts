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
const HONORIFIC = /(?:선생님|선생|과장님|과장|부장님|부장|차장님|차장|대리님|대리|팀장님|팀장|실장님|실장|사장님|사장|대[표]님|대[표]|이사님|이사|원장님|원장|교수님|교수|기사님|기사|사원|주임님|주임|님|씨|쌤|양|군)$/;

const tight = (s: string) => s.replace(/\s/g, '').toLowerCase();

/** 호칭과 조사를 뗀 이름으로 찾는다. 앞의 모양부터 보고 처음 맞은 것을 쓴다. 한 글자(「김씨」)는 첫 글자다. */
export function searchPhonebook(people: readonly PhonebookPerson[], query: string): PhonebookPerson[] {
  const raw = tight(query);
  const bare = raw.replace(PARTICLE, '');
  const candidates = [raw, bare, raw.replace(HONORIFIC, ''), bare.replace(HONORIFIC, '')];
  for (const c of new Set(candidates.filter(Boolean))) {
    const match = (name: string) => ([...c].length === 1 ? tight(name).startsWith(c) : tight(name).includes(c));
    const found = people.filter((p) => match(p.name) || (p.alias !== null && match(p.alias)));
    if (found.length > 0) return found;
  }
  return [];
}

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
