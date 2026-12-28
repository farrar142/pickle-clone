// 실제 전화의 확인 중 LiveKit·DB 를 봐야 하는 것(명세 14 §16). `deploy/check-phone.sh` 가 voice 컨테이너에서 부른다.
// 전화를 걸지 않고, 번호·주소·자격 같은 값은 내보내지 않는다.
import type { SipClient } from 'livekit-server-sdk';
import type { CallSettings } from '@pickle/protocol';
import { createCarrier, TRUNK_NAME } from '@pickle/voice';

export interface PhoneCheckDeps {
  settings: Pick<CallSettings, 'phoneSip' | 'phonePlan' | 'phoneInvalid'>;
  sip: Pick<SipClient, 'listSipOutboundTrunk' | 'listSipDispatchRule'>;
  /** 이번 과금 기간에 남은 발신 분. */
  minutesLeft(): Promise<number>;
  timeoutMs?: number;
}

export interface PhoneCheckResult {
  ok: boolean;
  lines: string[];
}

export async function checkPhone(deps: PhoneCheckDeps): Promise<PhoneCheckResult> {
  const { phoneSip: sip, phonePlan: plan, phoneInvalid } = deps.settings;
  if (!sip) {
    const why = phoneInvalid.length > 0 ? `: ${phoneInvalid.join(', ')}` : '';
    return { ok: false, lines: [`✗ 떠 있는 voice 의 전화 설정이 sip 이 아니다(.env 를 바꿨으면 다시 배포한다)${why}`] };
  }
  const result: PhoneCheckResult = { ok: true, lines: [] };
  // 오류 글에는 주소가 섞일 수 있어 버린다.
  const check = async (name: string, run: () => Promise<boolean>) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<false>((resolve) => (timer = setTimeout(resolve, deps.timeoutMs ?? 5000, false)));
    const passed = await Promise.race([run().catch(() => false), late]);
    clearTimeout(timer);
    result.lines.push(`${passed ? '✓' : '✗'} ${name}`);
    result.ok &&= passed;
  };

  await check('LiveKit 의 발신 트렁크가 지금 값과 같다', async () => {
    const want = createCarrier(sip.carrier).outboundTrunk(sip);
    const trunk = (await deps.sip.listSipOutboundTrunk()).find((t) => t.name === TRUNK_NAME);
    return !!trunk && trunk.address === want.address && trunk.numbers.join() === sip.number;
  });
  if (sip.inboundTls) await check('LiveKit 에 걸어 온 전화의 dispatch rule 이 있다', async () => (await deps.sip.listSipDispatchRule()).length > 0);
  await check('사용 장부를 읽는다', async () => {
    const left = await deps.minutesLeft();
    const name = plan.planName ? ` (${plan.planName})` : '';
    result.lines.push(`  이번 기간 남은 발신 ${left}분 / ${plan.monthlyMinutes}분${name}`);
    return true;
  });
  return result;
}
