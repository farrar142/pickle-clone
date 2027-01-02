// `/admin/admin.css`. 색·모서리·글꼴은 docs/design/system.md 의 값이다. 밝은 화면만 둔다.
// CSP 가 페이지 안의 스타일(`style` 속성 포함)을 막으므로 모양은 여기와 칸의 `css` 에 둔다.
export const BASE_CSS = `
:root{--g:#1E6B45;--gc:#C8EBD5;--ink:#1B1C19;--sub:#51564E;--bg:#FBF9F4;--sf:#fff;--alt:#F1EFE8;--ln:#DEDDD3;--er:#BA1A1A;--erc:#FFE9E6;--am:#FFDDA6;--amk:#2B1800;color-scheme:light}
*{box-sizing:border-box}
body{margin:0;padding:16px;background:var(--bg);color:var(--ink);font:14px/1.5 'Pretendard Variable',Pretendard,system-ui,sans-serif;overflow-wrap:anywhere}
.page{max-width:1080px;margin:0 auto}
.narrow{max-width:360px;margin:48px auto 0}
button,input,select,textarea{font:inherit;color:inherit}
a{color:var(--g)}
header{display:flex;align-items:center;gap:12px;margin-bottom:12px}
header b{font-size:17px}
header b,header form{flex:none}
header .me{margin-left:auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--sub);font-size:13px}
nav{display:flex;flex-wrap:wrap;gap:4px;border-bottom:1px solid var(--ln);margin-bottom:16px}
nav a{padding:10px 12px;white-space:nowrap;color:var(--sub);text-decoration:none;border-bottom:2px solid transparent}
nav a[aria-current=page]{color:var(--g);font-weight:700;border-color:var(--g)}
.n{display:inline-block;min-width:18px;padding:0 5px;border-radius:8px;background:var(--erc);color:#8C0F0F;font-size:12px;font-weight:700;text-align:center}
h1{font-size:16px;margin:0 0 10px}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
h2{font-size:16px;margin:0 0 10px}
h3{font-size:14px;margin:18px 0 8px}
.two{display:grid;grid-template-columns:minmax(220px,5fr) 7fr;gap:16px;align-items:start}
.two>*{min-width:0}
ul.list{list-style:none;margin:0;padding:0;background:var(--sf);border:1px solid var(--ln);border-radius:12px;overflow:hidden}
ul.list>li{padding:11px 14px;border-bottom:1px solid var(--ln)}
ul.list>li:last-child{border:0}
.row{display:block;color:inherit;text-decoration:none}
.t{display:flex;gap:8px;align-items:center;font-weight:600}
.t>:last-child{margin-left:auto}
.s{color:var(--sub);font-size:13px;font-weight:400}
.one{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card{background:var(--sf);border:1px solid var(--ln);border-radius:12px;padding:16px;margin-bottom:12px}
.chip{display:inline-block;padding:1px 8px;border-radius:8px;font-size:12px;font-weight:600;background:var(--alt);color:var(--sub)}
.chip.a{background:var(--am);color:var(--amk)}
.chip.r{background:var(--erc);color:#8C0F0F}
.chip.g{background:var(--gc);color:#002112}
.b{display:inline-block;border:1px solid var(--ln);background:var(--sf);border-radius:10px;padding:8px 14px;cursor:pointer;font-weight:600;min-height:40px;color:inherit;text-decoration:none}
.b.p{background:var(--g);border-color:var(--g);color:#fff}
.b.d{color:var(--er)}
.acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;align-items:center}
.in{border:1px solid #767A72;background:var(--sf);border-radius:10px;padding:8px 12px;min-height:40px;min-width:0;max-width:100%}
.field{display:block;margin-bottom:10px}
.field .in{display:block;width:100%}
.wide{width:100%;margin-top:8px}
.notice{background:var(--gc);color:#002112;border-radius:10px;padding:10px 14px;margin:0 0 12px}
.error{background:var(--erc);color:#8C0F0F;border-radius:10px;padding:10px 14px;margin:0 0 12px}
dl{display:grid;grid-template-columns:96px minmax(0,1fr);gap:6px 12px;margin:0}
dt{color:var(--sub)}
dd{margin:0}
[tabindex="-1"]:focus{outline:none}
@media(max-width:600px){.two{grid-template-columns:minmax(0,1fr)}nav{gap:0}nav a{padding:10px 7px}}
`;
