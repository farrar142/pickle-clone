// 확장 아이콘과 스토어 그림을 다시 그린다: `node pc/store/images.mjs` (playwright 의 chromium 이 있어야 한다).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const store = dirname(fileURLToPath(import.meta.url));
const root = join(store, '..', '..');
const { chromium } = createRequire(join(root, 'server/packages/computer/package.json'))('playwright-core');

/** 앱의 런처 아이콘과 같은 그림. */
const vector = readFileSync(join(root, 'android/app/src/main/res/drawable/ic_launcher_foreground.xml'), 'utf8');
const color = (argb) => `#${argb.slice(3)}`;
const paths = [...vector.matchAll(/<path ([^>]*)\/>/g)].map(([, attributes]) => {
  const get = (name) => attributes.match(new RegExp(`android:${name}="([^"]*)"`))?.[1];
  const fill = get('fillColor');
  const stroke = get('strokeColor');
  return `<path d="${get('pathData')}" fill="${fill ? color(fill) : 'none'}"${stroke ? ` stroke="${color(stroke)}" stroke-width="${get('strokeWidth')}" stroke-linecap="round"` : ''}/>`;
}).join('');
/** 바탕까지 그린 아이콘. `viewBox` 0 0 48 48. */
const pickle = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 48 48"><rect width="48" height="48" rx="11" fill="#1e6b45"/><g transform="rotate(45 24 24)">${paths.replaceAll('#1E6B45', '#0f4a2e')}</g></svg>`;

const extension = join(store, '..', 'extension');
const popup = readFileSync(join(extension, 'popup.html'), 'utf8')
  .replace('<link rel="stylesheet" href="popup.css">', `<style>${readFileSync(join(extension, 'popup.css'), 'utf8')}</style>`)
  .replace('<script src="popup.js"></script>', `<script>
    const state = { status: { pcName: '거실 PC', displayName: '나', level: 'ask_irreversible', online: true, running: true, userTabs: true }, userTabs: true, borrowed: [] };
    window.chrome = { runtime: { sendMessage: async () => state, onMessage: { addListener() {} } } };
  </script><script>${readFileSync(join(extension, 'popup.js'), 'utf8')}</script>`);

const frame = (width, height, body) => `<!doctype html><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  body { margin: 0; width: ${width}px; height: ${height}px; display: flex; align-items: center; justify-content: center; gap: 96px; background: #eef3ea; color: #1b1c19; font-family: 'Noto Sans CJK KR', sans-serif; }
  h1 { margin: 24px 0 8px; font-size: 52px; line-height: 1.3; }
  p { margin: 0; font-size: 26px; color: #51564e; }
  iframe { width: 292px; height: 400px; border: 0; border-radius: 16px; zoom: 1.5; box-shadow: 0 12px 40px #0002; background: #fbf9f4; }
</style>${body}`;

const browser = await chromium.launch();
async function shot(path, width, height, html, omitBackground = false) {
  const page = await browser.newPage({ viewport: { width, height }, colorScheme: 'light' });
  await page.setContent(html);
  const inner = page.frames()[1];
  if (inner) await inner.waitForSelector('#main:not([hidden])');
  await page.screenshot({ path, omitBackground });
  await page.close();
}
for (const size of [16, 48]) await shot(join(extension, 'icons', `${size}.png`), size, size, `<body style="margin:0">${pickle(size)}`, true);
// 스토어 아이콘은 96px 그림에 16px 여백.
await shot(join(extension, 'icons', '128.png'), 128, 128, `<body style="margin:16px">${pickle(96)}`, true);
const srcdoc = popup.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
await shot(join(store, 'screenshot-1280x800.png'), 1280, 800, frame(1280, 800, `<div>${pickle(96)}<h1>내 PC 크롬에서<br>피클이 일해요</h1><p>진행 중인 일은 언제든 멈출 수 있어요</p></div><iframe srcdoc="${srcdoc}"></iframe>`));
await shot(join(store, 'promo-440x280.png'), 440, 280, frame(440, 280, `<div style="text-align:center">${pickle(112)}<h1 style="font-size:40px">피클 클론</h1></div>`));
await browser.close();
