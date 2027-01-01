import { tool, type ToolSet } from 'ai';
import { LOOK_COLORS, LOOK_MATERIALS, LOOK_SHAPES, type LookColor, type LookMaterial, type LookShape, type PickleLook } from '@pickle/protocol';
import { obj } from './tools.js';

export const SET_PICKLE_LOOK = 'set_pickle_look';

export interface LookInput {
  kind?: 'default' | 'plain' | 'shape';
  shape?: LookShape;
  color?: LookColor;
  material?: LookMaterial;
  quote: string;
}

/** 모습·색·모양·재질을 두고 한 말인지 보는 낱말(ko·en·ja). */
const LOOK_WORDS = [
  /모습|색|모양|재질|단색|자음|기본|원래|동그라미|동글|물방울|콩|구름|별|하트|네모|꽃|민무늬|젤리|뜨개|점박이|고무찰흙|찰흙|금속|솜털|울(?![었지고음어])|풍선|발광|빛나|얼음|보석|갈색|남색|청록|올리브|하늘|민트|베이지|풀색|초록|녹색|파란|파랑|보라|분홍|핑크|빨간|빨강|주황|노란|노랑|회색|[ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ]/,
  /\b(look|colou?r|shape|material|plain|default|original|circle|round|drop|bean|cloud|star|heart|square|flower|matte|jelly|knit(ted)?|dots?|dotted|clay|metal(lic)?|fuzz(y)?|wool|balloon|glow(ing)?|ice|gem|brown|indigo|teal|olive|sky|mint|beige|lavender|grass|green|blue|purple|pink|red|orange|yellow|gr[ae]y)\b/i,
  /見た目|色|形|素材|丸|しずく|豆|雲|星|ハート|四角|花|ゼリー|ニット|ドット|粘土|メタル|金属|ふわ|ウール|風船|発光|氷|宝石|茶|ブラウン|インディゴ|ティール|オリーブ|水色|ミント|ベージュ|ラベンダー|草色|緑|青|紫|ピンク|赤|オレンジ|黄|灰|グレー|元に|デフォルト/,
];

export const saysLook = (quote: string): boolean => LOOK_WORDS.some((w) => w.test(quote));

/** 피클의 모습을 바꾸는 도구(명세 19 §2). 대화 차례에만 준다. 실행은 부르는 쪽이 한다. */
export function lookToolSet(): ToolSet {
  return {
    [SET_PICKLE_LOOK]: tool({
      description:
        '피클의 겉모습을 분명히 말했을 때만 부른다. 화면 밝기·앱 색은 아니다. 목록에 없는 색·모양·재질(3D·동물·사진 포함)은 가까운 값으로 바꾸지 않고 고를 수 있는 것을 말한다. 「귀엽게」·「모습 바꾸고 싶어」처럼 값이 없는 말은 open_screen(pickle). 「동그라미」·「丸」는 plain, 「동글 모양」만 shape 의 round.',
      inputSchema: obj(
        {
          kind: { type: 'string', enum: ['default', 'plain', 'shape'], description: 'default: 원래 모습, plain: 단색 동그라미, shape: 자음·모양' },
          shape: { type: 'string', enum: [...LOOK_SHAPES], description: 'round 동글, drop 물방울, bean 콩, cloud 구름, star 별, heart 하트, square 네모, flower 꽃' },
          color: { type: 'string', enum: [...LOOK_COLORS] },
          material: { type: 'string', enum: [...LOOK_MATERIALS], description: 'matte 민무늬, jelly 젤리, knit 뜨개질, dots 점박이, clay 고무찰흙, metal 금속, fuzz 솜털, wool 울, balloon 풍선, glow 발광, ice 얼음, gem 보석' },
          quote: { type: 'string', description: '사용자의 가장 최근 말에서 그대로 옮긴 부분' },
        },
        ['quote'],
      ),
    }),
  };
}

export function parseLookInput(input: unknown): { ok: true; value: LookInput } | { ok: false; error: string } {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const quote = typeof i.quote === 'string' ? i.quote.trim() : '';
  const lists = { kind: ['default', 'plain', 'shape'], shape: LOOK_SHAPES, color: LOOK_COLORS, material: LOOK_MATERIALS } as const;
  const value: Record<string, unknown> = { quote };
  let bad = !quote;
  for (const [key, list] of Object.entries(lists)) {
    if (i[key] === undefined || i[key] === null) continue;
    if ((list as readonly unknown[]).includes(i[key])) value[key] = i[key];
    else bad = true;
  }
  return bad || Object.keys(value).length < 2
    ? { ok: false, error: `${SET_PICKLE_LOOK} 입력이 제한을 벗어났다: kind·shape·color·material 가운데 하나 이상을 목록의 값으로, quote 는 사용자의 말에서 옮긴 글. 값을 모르면 open_screen(pickle) 을 부른다.` }
    : { ok: true, value: value as unknown as LookInput };
}

/** 말하지 않은 값은 지금 값, 없으면 초록·민무늬. */
export function mergeLook(current: PickleLook, input: LookInput): PickleLook {
  if (input.kind === 'default') return null;
  const kind = input.kind ?? (input.shape || input.material ? 'shape' : (current?.kind ?? 'plain'));
  const color = input.color ?? current?.color ?? 'green';
  if (kind === 'plain') return { kind, color };
  const shaped = current?.kind === 'shape' ? current : null;
  return { kind, color, shape: input.shape ?? shaped?.shape ?? 'round', material: input.material ?? shaped?.material ?? 'matte' };
}
