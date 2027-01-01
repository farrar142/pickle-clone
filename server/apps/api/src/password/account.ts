import { and, eq, inArray, max, or } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { authIdentities, devices, phoneCodes, smsSends, users, verifiedPhones, type Db } from '@pickle/db';
import { closeSessionCalls, phoneMatchHash, removeVerifiedPhone, userLocale, type CallDeps } from '@pickle/events';
import { ownMobileNumber } from '@pickle/protocol';
import type { MailSender } from '../mail/sender.js';
import { dropSavedRecoveryCodes, mailIn, newOperatorCode, removedMail } from './codes.js';
import { announceSignInCut, cutSignIns, removeEmailLogin } from './cut.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const USAGE = '사용: account list | account recover <이메일> | account logout <id> | account remove-email <이메일> | account release-phone <번호> | account reset-sms <id 또는 이메일>';

export interface AccountDeps {
  db: Db;
  redis: Redis;
  now: () => number;
  print: (line: string) => void;
  /** 통화가 켜진 배포만. 끊은 세션의 통화 방을 지운다. */
  rooms?: CallDeps['rooms'];
  /** 메일을 설정한 배포만. */
  mail?: Pick<MailSender, 'send'>;
  /** 번호 인증(명세 17)을 쓰는 서버의 `PHONEBOOK_KEY`. */
  phonebookKey?: string | null;
}

/** 서버 컴퓨터에서 돌리는 계정 명령(명세 09 §9). 네트워크 API 는 만들지 않는다. 돌려주는 값은 종료 코드. */
export async function runAccount(args: string[], { db, redis, now, print, rooms, mail, phonebookKey }: AccountDeps): Promise<number> {
  const [command, arg] = args.filter((a) => a !== '--');
  if (command === 'list') {
    const rows = await db
      .select({ id: users.id, provider: authIdentities.provider, email: authIdentities.email, last: max(devices.lastSeenAt) })
      .from(users)
      .leftJoin(authIdentities, eq(authIdentities.userId, users.id))
      .leftJoin(devices, eq(devices.userId, users.id))
      .groupBy(users.id, authIdentities.provider, authIdentities.email)
      .orderBy(users.id);
    const byUser = new Map<string, { emails: Set<string>; methods: Set<string>; last: Date | null }>();
    for (const r of rows) {
      const u = byUser.get(r.id) ?? { emails: new Set<string>(), methods: new Set<string>(), last: r.last };
      if (r.email) u.emails.add(r.email);
      if (r.provider) u.methods.add(r.provider);
      byUser.set(r.id, u);
    }
    print('id\t이메일\t방식\t마지막 로그인');
    for (const [id, u] of byUser) print([id, [...u.emails].join(',') || '-', [...u.methods].join(',') || '-', u.last?.toISOString() ?? '-'].join('\t'));
    return 0;
  }
  if (command === 'recover' && arg) {
    const [found] = await db
      .select({ userId: authIdentities.userId })
      .from(authIdentities)
      .where(and(eq(authIdentities.provider, 'password'), eq(authIdentities.subject, arg.trim().toLowerCase())))
      .limit(1);
    if (!found) {
      print('그 주소의 이메일 로그인이 없다.');
      return 1;
    }
    print(await newOperatorCode(db, found.userId, new Date(now())));
    print('15분 안에 한 번 쓸 수 있다. 앱의 「비밀번호를 잊었어요」에 넣는다.');
    return 0;
  }
  if (command === 'logout' && arg && UUID_RE.test(arg)) {
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, arg)).limit(1);
    if (!user) {
      print('그런 계정이 없다.');
      return 1;
    }
    const ids = await db.transaction(async (tx) => {
      const cut = await cutSignIns(tx, user.id, new Date(now()));
      await dropSavedRecoveryCodes(tx, user.id);
      return cut;
    });
    await announceSignInCut(db, redis, user.id, ids);
    await closeSessionCalls({ db, redis, rooms }, user.id, 'all', now());
    print(`세션 ${ids.length}개를 끊었다.`);
    return 0;
  }
  if (command === 'remove-email' && arg) {
    const email = arg.trim().toLowerCase();
    const [found] = await db
      .select({ userId: authIdentities.userId })
      .from(authIdentities)
      .where(and(eq(authIdentities.provider, 'password'), eq(authIdentities.subject, email)))
      .limit(1);
    if (!found) {
      print('그 주소의 이메일 로그인이 없다.');
      return 1;
    }
    const done = await db.transaction((tx) => removeEmailLogin(tx, found.userId, email, new Date(now())));
    if (!done) {
      print('다른 로그인 방법이 없는 계정이라 지우지 않았다.');
      return 1;
    }
    await announceSignInCut(db, redis, found.userId, done.sessionIds);
    await closeSessionCalls({ db, redis, rooms }, found.userId, { only: done.sessionIds }, now());
    print(`이메일 로그인을 지우고 세션 ${done.sessionIds.length}개를 끊었다.`);
    if (done.remaining.length === 0) print('계정에 남은 주소가 없어 알리지 못했다.');
    for (const to of done.remaining) {
      try {
        if (!mail) throw new Error('unset');
        await mail.send(mailIn(await userLocale(db, found.userId), removedMail(to, email)));
        print(`알렸다: ${to}`);
      } catch {
        print(`알림 메일을 보내지 못했다: ${to}`);
      }
    }
    return 0;
  }
  // 번호는 출력하지 않는다.
  if (command === 'release-phone' && arg) {
    // 다른 나라 번호는 `+국가번호…` 로 적는다.
    const number = /^\+[1-9]\d{6,16}$/.test(arg) ? arg : ownMobileNumber(arg);
    if (!number || !phonebookKey) {
      print(number ? 'PHONEBOOK_KEY 가 없다.' : '010으로 시작하는 번호를 적는다.');
      return 1;
    }
    const [found] = await db.select({ userId: verifiedPhones.userId }).from(verifiedPhones).where(eq(verifiedPhones.numberHash, phoneMatchHash(phonebookKey, number)));
    if (!found) {
      print('그 번호를 인증한 계정이 없다.');
      return 1;
    }
    await db.transaction((tx) => removeVerifiedPhone(tx, found.userId, new Date(now())));
    print(`계정 ${found.userId} 의 번호를 풀었다.`);
    return 0;
  }
  if (command === 'reset-sms' && arg) {
    const [user] = UUID_RE.test(arg)
      ? await db.select({ id: users.id }).from(users).where(eq(users.id, arg))
      : await db.select({ id: authIdentities.userId }).from(authIdentities).where(eq(authIdentities.email, arg.trim().toLowerCase())).limit(1);
    if (!user) {
      print('그런 계정이 없다.');
      return 1;
    }
    await db.transaction(async (tx) => {
      const numbers = tx.select({ hash: smsSends.numberHash }).from(smsSends).where(eq(smsSends.userId, user.id));
      await tx.update(smsSends).set({ outcome: 'reset' }).where(or(eq(smsSends.userId, user.id), inArray(smsSends.numberHash, numbers)));
      await tx.update(phoneCodes).set({ attempts: 0 }).where(eq(phoneCodes.userId, user.id));
    });
    print('코드 발송 수와 틀린 횟수를 비웠다.');
    return 0;
  }
  print(USAGE);
  return 1;
}
