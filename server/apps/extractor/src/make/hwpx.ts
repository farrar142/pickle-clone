// 한글 문서(.hwpx, OWPML). 글과 표만 담는다.
import { writeZip } from '../zipWrite.js';
import type { Block, Cell, Lang, Table } from './content.js';
import { columnWidths } from './measure.js';

const HEAD_NS = 'http://www.hancom.co.kr/hwpml/2011/';
const NS = ['app:app', 'hp:paragraph', 'hp10:paragraph', 'hs:section', 'hc:core', 'hh:head', 'hm:master-page', 'hpf:package']
  .map((pair) => {
    const [prefix, path] = pair.split(':') as [string, string];
    const version = prefix === 'hp10' ? HEAD_NS.replace('2011', '2016') : HEAD_NS;
    return `xmlns:${prefix}="${prefix === 'hpf' ? 'http://www.hancom.co.kr/schema/2011/hpf' : `${version}${path}`}"`;
  })
  .join(' ');
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>';

/** A4 에 좌우 여백 30mm 를 뺀 본문 폭(HWPUNIT, 1/7200 inch). */
const WIDTH = 42520;

const FONT: Record<Lang, string> = { ko: '함초롬바탕', en: '함초롬바탕', ja: 'MS Mincho', 'zh-Hant': 'PMingLiU', tr: '함초롬바탕' };
const LANGS = ['HANGUL', 'LATIN', 'HANJA', 'JAPANESE', 'OTHER', 'SYMBOL', 'USER'];
const LANG_ATTRS = ['hangul', 'latin', 'hanja', 'japanese', 'other', 'symbol', 'user'];
const each = (value: number) => LANG_ATTRS.map((name) => `${name}="${value}"`).join(' ');

/** 글자 모양: 본문, 표 머리, 문서 제목, 제목 1~3. id 는 이 배열의 자리다. */
const CHARS = [
  { size: 1000, bold: false },
  { size: 1000, bold: true },
  { size: 1800, bold: true },
  { size: 1500, bold: true },
  { size: 1300, bold: true },
  { size: 1100, bold: true },
] as const;
const BODY = 0;
const BOLD = 1;
const TITLE = 2;
const HEADING = { 1: 3, 2: 4, 3: 5 } as const;

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const line = (side: string, type: string) => `<hh:${side} type="${type}" width="0.12 mm" color="#000000"/>`;
const borderFill = (id: number, type: string) =>
  `<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>${['leftBorder', 'rightBorder', 'topBorder', 'bottomBorder'].map((s) => line(s, type)).join('')}${line('diagonal', 'NONE')}</hh:borderFill>`;

const charPr = ({ size, bold }: (typeof CHARS)[number], id: number) =>
  `<hh:charPr id="${id}" height="${size}" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"><hh:fontRef ${each(0)}/><hh:ratio ${each(100)}/><hh:spacing ${each(0)}/><hh:relSz ${each(100)}/><hh:offset ${each(0)}/>${bold ? '<hh:bold/>' : ''}<hh:underline type="NONE" shape="SOLID" color="#000000"/><hh:strikeout shape="NONE" color="#000000"/><hh:outline type="NONE"/><hh:shadow type="NONE" color="#C0C0C0" offsetX="10" offsetY="10"/></hh:charPr>`;

const header = (lang: Lang) =>
  `${XML}<hh:head ${NS} version="1.4" secCnt="1"><hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/><hh:refList>` +
  `<hh:fontfaces itemCnt="${LANGS.length}">${LANGS.map((l) => `<hh:fontface lang="${l}" fontCnt="1"><hh:font id="0" face="${FONT[lang]}" type="TTF" isEmbedded="0"/></hh:fontface>`).join('')}</hh:fontfaces>` +
  `<hh:borderFills itemCnt="2">${borderFill(1, 'NONE')}${borderFill(2, 'SOLID')}</hh:borderFills>` +
  `<hh:charProperties itemCnt="${CHARS.length}">${CHARS.map(charPr).join('')}</hh:charProperties>` +
  '<hh:tabProperties itemCnt="1"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/></hh:tabProperties>' +
  '<hh:paraProperties itemCnt="1"><hh:paraPr id="0" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0"><hh:align horizontal="JUSTIFY" vertical="BASELINE"/><hh:heading type="NONE" idRef="0" level="0"/><hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/><hh:autoSpacing eAsianEng="0" eAsianNum="0"/><hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin><hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/><hh:border borderFillIDRef="1" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/></hh:paraPr></hh:paraProperties>' +
  '<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles>' +
  '</hh:refList><hh:trackchangeConfig flags="0"/></hh:head>';

const SECTION_SETUP =
  '<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" outlineShapeIDRef="0" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/><hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/><hp:pagePr landscape="WIDELY" width="59528" height="84186" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>';

const paragraph = (runs: string) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${runs}</hp:p>`;
const run = (text: string, char: number) => `<hp:run charPrIDRef="${char}"><hp:t>${escape(text.replace(/\t/g, '    '))}</hp:t></hp:run>`;
/** 줄마다 한 문단. */
const paragraphs = (text: string, char: number) => text.split('\n').map((t) => paragraph(run(t, char))).join('');

function table({ header: head, rows }: Table, id: number): string {
  const all: Cell[][] = [...(head ? [head] : []), ...rows];
  const widths = columnWidths(all, WIDTH, 3000).map(Math.floor);
  const height = 1800;
  const body = all
    .map(
      (row, r) =>
        `<hp:tr>${widths
          .map((width, c) => {
            const isHead = r === 0 && head !== undefined;
            return `<hp:tc name="" header="${isHead ? 1 : 0}" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${paragraphs(String(row[c] ?? ''), isHead ? BOLD : BODY)}</hp:subList><hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${width}" height="${height}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc>`;
          })
          .join('')}</hp:tr>`,
    )
    .join('');
  return paragraph(
    `<hp:run charPrIDRef="${BODY}"><hp:tbl id="${id}" zOrder="${id}" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="${all.length}" colCnt="${widths.length}" cellSpacing="0" borderFillIDRef="2" noAdjust="0">` +
      `<hp:sz width="${widths.reduce((a, b) => a + b, 0)}" widthRelTo="ABSOLUTE" height="${height * all.length}" heightRelTo="ABSOLUTE" protect="0"/>` +
      '<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>' +
      '<hp:outMargin left="283" right="283" top="283" bottom="283"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>' +
      `${body}</hp:tbl><hp:t/></hp:run>`,
  );
}

export function makeHwpx(title: string, blocks: Block[], lang: Lang): Uint8Array {
  let tables = 0;
  const body = blocks
    .map((b) => {
      switch (b.type) {
        case 'heading':
          return paragraphs(b.text, HEADING[b.level]);
        case 'paragraph':
          return paragraphs(b.text, BODY);
        case 'bullets':
          return b.items.map((item) => paragraphs(`• ${item}`, BODY)).join('');
        case 'table':
          return table(b, ++tables);
      }
    })
    .join('');
  const section = `${XML}<hs:sec ${NS}>${paragraph(`<hp:run charPrIDRef="${BODY}">${SECTION_SETUP}</hp:run>${title ? run(title, TITLE) : ''}`)}${body}</hs:sec>`;
  const preview = [title, ...blocks.flatMap((b) => (b.type === 'bullets' ? b.items : b.type === 'table' ? [...(b.header ? [b.header] : []), ...b.rows].map((r) => r.join(' ')) : [b.text]))].join('\r\n').slice(0, 1000);

  const text = new TextEncoder();
  const files: Array<[string, string]> = [
    ['version.xml', `${XML}<hv:HCFVersion xmlns:hv="${HEAD_NS}version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="1.4" application="Pickle" appVersion="1"/>`],
    ['Contents/header.xml', header(lang)],
    ['Contents/section0.xml', section],
    ['Preview/PrvText.txt', preview],
    ['settings.xml', `${XML}<ha:HWPApplicationSetting xmlns:ha="${HEAD_NS}app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>`],
    ['META-INF/container.xml', `${XML}<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/><ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/></ocf:rootfiles></ocf:container>`],
    ['META-INF/manifest.xml', `${XML}<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`],
    [
      'Contents/content.hpf',
      `${XML}<opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version="" unique-identifier="" id=""><opf:metadata><opf:title>${escape(title)}</opf:title><opf:language>${lang}</opf:language></opf:metadata><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="settings" href="settings.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>`,
    ],
  ];
  return writeZip([{ name: 'mimetype', data: text.encode('application/hwp+zip'), stored: true }, ...files.map(([name, value]) => ({ name, data: text.encode(value) }))]);
}
