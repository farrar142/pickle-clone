import fs from 'node:fs';

const KOREAN = ['Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans KR', 'Noto Sans CJK KR'];
for (const file of process.argv.slice(2)) {
  const html = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(
    file,
    html.replace(/((['"]|&quot;|&#39;|\\")JetBrains Mono\2), ?(?=ui-monospace|monospace)/g, (_, font, q) =>
      `${font}, ${KOREAN.map((f) => q + f + q).join(', ')}, `,
    ),
  );
}
