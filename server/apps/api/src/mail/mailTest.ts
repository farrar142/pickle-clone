import { loadMailConfig, type MailConfig } from './config.js';
import { isMailAddress, SmtpMailSender, toMailError, type MailSender, type MailStage } from './sender.js';
import { MAIL_FIX_KEYS } from './service.js';

const STAGES: Record<MailStage, string> = { connect: '연결', tls: 'TLS', auth: '인증', from: '보내는 주소', recipient: '받는 주소', message: '접수' };

/** `mail-test <주소>`: 검사 메일 하나를 보내고 어디서 멈췄는지 말한다. 끝 코드를 돌려준다. */
export async function runMailTest(
  args: string[],
  env: NodeJS.ProcessEnv,
  print: (line: string) => void,
  sender: (config: MailConfig) => MailSender = (config) => new SmtpMailSender(config),
): Promise<number> {
  const [to, ...rest] = args;
  if (!to || rest.length > 0 || !isMailAddress(to)) {
    print('쓰는 법: mail-test <받는 주소>');
    return 2;
  }
  let config: MailConfig;
  try {
    config = loadMailConfig(env);
  } catch (e) {
    print(`설정: ${(e as Error).message}`);
    return 1;
  }
  print(`설정: MAIL_PRESET=${config.preset}, TLS=${config.tls}, 포트 ${config.port}`);
  if (config.tls === 'none') print('주의: 암호화 없이 보낸다');
  try {
    const mail = sender(config);
    await mail.check();
    await mail.send({ to, subject: '피클 검사 메일', text: '이 메일이 보이면 메일 설정이 맞습니다.' });
  } catch (e) {
    const error = toMailError(e);
    print(`${STAGES[error.stage]} 단계에서 멈췄다${error.responseCode === null ? '' : ` (SMTP ${error.responseCode})`} — 확인할 것: ${MAIL_FIX_KEYS[error.stage]}`);
    return 1;
  }
  print('접수: 메일 서버가 받았다. 오지 않으면 스팸함을 확인한다.');
  return 0;
}
