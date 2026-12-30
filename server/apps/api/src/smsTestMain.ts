// `deploy/check-sms.sh --send` 가 api 컨테이너에서 부른다. 번호는 표준 입력으로 받고 출력하지 않는다.
import { text } from 'node:stream/consumers';
import { loadSmsConfig, sendSms, SMS_SENDERS } from '@pickle/events';
import { ownMobileNumber } from '@pickle/protocol';

const config = loadSmsConfig(process.env);
const number = ownMobileNumber(await text(process.stdin));
if (!config || !number) {
  console.error(config ? '010으로 시작하는 번호를 적는다.' : '번호 인증을 끈 서버다.');
  process.exit(1);
}
const result = await sendSms(SMS_SENDERS[config.provider], number, '[Pickle] 문자 발송 시험이에요.');
if (!result.ok) console.error(`보내지 못했다: ${result.error} ${result.code ?? ''}`.trim());
process.exit(result.ok ? 0 : 1);
