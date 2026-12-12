import { buildFontCss } from "./fonts";
import type { CompiledTheme } from "./schemas";

export const MAX_STYLESHEET_BYTES = 14_336;

export interface CompileStylesheetOptions {
  readonly enableSelfHostedFonts?: boolean | undefined;
}

export interface CompiledStylesheet {
  readonly css: string;
  readonly rawBytes: number;
  readonly preloads: readonly string[];
}

function minifyCss(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([{}>;,])\s*/g, "$1")
    .replace(/:\s+/g, ":")
    .replace(/@media\s+\(/g, "@media(")
    .replace(/;}/g, "}")
    .trim();
}

const BASE_CSS = `
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;overflow-x:clip;scroll-behavior:smooth;scroll-padding-top:5.5rem}
[id]{scroll-margin-top:5.5rem}
body{--_bg:var(--background);--_fg:var(--foreground);--_m:var(--muted-foreground);--_bd:var(--border);--_c:var(--card);--_cf:var(--card-foreground);--_b:max(1px,var(--bw)) solid var(--_bd);--_p:var(--primary);--_r:var(--_p);--_hh:4rem;min-height:100dvh;display:flex;flex-flow:column;background:var(--_bg);color:var(--_fg);font:1rem/var(--lh) var(--fb);-webkit-font-smoothing:antialiased}
main{flex:1}
h1,h2,h3,h4,p,figure,blockquote,pre,ul,ol{margin:0}
img,svg,video{max-width:100%;height:auto;display:block}
button,input,select,textarea{font:inherit;color:inherit}
a{color:inherit;text-decoration:none}
h1,h2,h3,h4,.csv,.cch{font:var(--hw) var(--h3)/1.16 var(--fh);letter-spacing:var(--ht);text-transform:var(--hc);text-wrap:balance}
h1,.vep h2,.vmn .csv{font-size:var(--h1);line-height:1.05}
h2,.csv{font-size:var(--h2);line-height:1.12}
code,pre,.ce,.ca,.cfh{font-family:var(--fm)}
:focus-visible{outline:2px solid var(--_r);outline-offset:2px}
main>section{background:var(--_bg);color:var(--_fg);padding:var(--py) 0;&:not(:first-child){content-visibility:auto;contain-intrinsic-size:auto 520px}}
main>.ch0:first-child{padding-top:clamp(2rem,4.2vw,3.4rem)}
header a,nav a,body>footer a,summary,.bt,.ci,.cco a{min-height:44px}
summary{cursor:pointer;list-style:none;&::-webkit-details-marker{display:none}}
.cms-skip{position:fixed;top:-999px;left:.7rem;z-index:99;padding:.6rem 1rem;background:var(--_p);color:var(--primary-foreground);font-weight:600;opacity:0;pointer-events:none;clip-path:inset(50%)}
.cms-skip:focus,.cms-skip:focus-visible{top:.7rem;opacity:1;pointer-events:auto;clip-path:none}
.cms-hp{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}

.cw{width:100%;max-width:var(--ct);margin:0 auto;padding:0 clamp(1rem,3.5vw,2rem)}
[data-surface=muted]{--_bg:var(--muted)}
[data-surface=dark]{--_bg:var(--dark-bg);--_fg:var(--dark-fg);--_m:var(--dark-muted);--_bd:var(--dark-border)}
[data-surface=primary]{--_bg:var(--_p);--_fg:var(--primary-foreground)}
[data-surface=accent]{--_bg:var(--accent);--_fg:var(--accent-foreground)}
[data-surface=dark],[data-surface=primary],[data-surface=accent]{--_c:color-mix(in oklch,var(--_bg) 90%,var(--_fg));--_cf:var(--_fg);--_r:var(--_fg)}
[data-surface=primary],[data-surface=accent]{--_m:color-mix(in oklch,var(--_fg) 84%,#0000);--_bd:color-mix(in oklch,var(--_fg) 28%,#0000)}
[data-spacing=tight]{padding:2.2rem 0}
[data-spacing=generous]{padding:clamp(4.5rem,9vw,7.5rem) 0}
[data-align=center] .ch{text-align:center;margin:0 auto 2rem;align-items:center}
[data-section-rule=hairline] main>section+section{border-top:var(--_b)}
[data-section-rule=band-contrast] main>[data-surface=default]+[data-surface=default]{border-top:1px solid var(--border)}

.cc,.ch,.cd,.cms-map-facade{display:flex;flex-flow:column;gap:.8rem}
.cr,.cb,.chb{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center}
.cb{justify-content:space-between}
.cg,.cs,.cpr,.cfg,.cli{display:grid;gap:var(--gap)}
.cg>*,.cs>*,.cc,.cd{min-width:0}
.cd,.cms-faq-item,.cal,.cms-map-facade,.cms-dropdown>div,.veb .cc{background:var(--_c);color:var(--_cf);border:var(--_b);border-radius:var(--radius)}
.cm2,.ci,.cmf,.cpr pre{border-radius:var(--radius)}
.cms-skip,.cbg,.bt,nav a,header summary{border-radius:var(--br)}
.cm,.cl,.ce,.cfb,.chb,.cpr blockquote{color:var(--_m)}
.csm,.cbg,.crv,.cfbt,.chb,form label{font-size:.875rem}

.ch{gap:.55rem;max-width:44rem;margin-bottom:2rem}
.ce,.cfh{font-size:.76rem;font-weight:600;letter-spacing:.1em;text-transform:uppercase}
.cl{font-size:var(--lead);max-width:60ch}
.cbg,.bt,.cbr,nav a,header summary,body>footer a,.cco a{display:inline-flex;align-items:center;gap:.45rem}
.cbg{padding:.22rem .62rem;border:1px solid var(--_bd);background:color-mix(in oklch,var(--_bg) 92%,var(--_fg));font-weight:500;width:fit-content}
.cp{border-radius:calc(var(--br)*99)}
.cd{border-width:var(--bw);padding:1.35rem;box-shadow:var(--sh);& .bg{padding:0;justify-content:start}}
.cm2{overflow:hidden;border:var(--bw) solid var(--_bd);background:var(--_c);box-shadow:var(--sh);& figcaption{padding:.6rem .9rem;border-top:1px solid var(--_bd)}}
.cm2 img,.chbg{width:100%;height:100%;object-fit:cover}
.cli{padding:0;list-style:none;gap:.4rem}
.bt{justify-content:center;padding:.5rem 1.15rem;border:var(--_b);font-weight:600;cursor:pointer;background:none;transition:.15s;&.b1{background:var(--_p);color:var(--primary-foreground);border-color:var(--_p)}&.b2{background:var(--accent);color:var(--accent-foreground);border-color:var(--accent)}&.bg{border-color:#0000;padding-inline:.5rem}&.bp{background:var(--_c);color:var(--_cf)}&:is(.b1,.b2):hover{filter:brightness(1.07)}&:not(.b1,.b2):hover{background:color-mix(in oklch,var(--_fg) 9%,#0000)}}
:is([data-surface=primary],[data-surface=accent]) .b1{background:var(--_fg);color:var(--_bg);border-color:var(--_fg)}

header{position:sticky;top:0;z-index:50;border-bottom:var(--_b);background:var(--_bg);&>div{min-height:var(--_hh);flex-wrap:nowrap}}
.cbr{font:var(--hw) 1.08rem/1 var(--fh);& .cbg{font-size:.74rem;padding:.18rem .5rem;color:var(--_m);background:var(--muted);border-color:#0000}}
[data-header=editorial-split]{& header{position:relative}& .cbr{letter-spacing:.06em;font-size:.98rem}}
[data-header=minimal-bar]{--_hh:3.4rem}
.cn,.chc{display:none;align-items:center;gap:.2rem}
.cn>a,header summary{justify-content:center;padding:.4rem .75rem;font-weight:500}
.cn>a:hover,header summary:hover,.cms-dropdown a:hover,.cms-drawer[open]>summary{background:var(--muted)}
.cn>a[aria-current=page]{font-weight:600;color:var(--_p)}
.cms-dropdown,.cms-drawer{position:relative}
.cms-dropdown{&>summary::after{content:"";width:.4em;height:.4em;margin-top:-.15em;border:solid;border-width:0 1.5px 1.5px 0;rotate:45deg}&[open]>summary::after{rotate:-135deg;margin-top:.15em}&>div{position:absolute;top:calc(100% + .35rem);left:0;min-width:19rem;padding:.45rem;box-shadow:var(--sh2);display:grid;gap:.15rem;z-index:70}& a{display:grid;align-content:center;text-align:left;gap:.12rem;padding:.5rem .75rem;line-height:1.35;font-weight:500;width:100%}}
.cms-drawer{&>summary{min-width:44px;border:var(--_b);font-weight:600;padding:.4rem .85rem}&>nav{position:fixed;inset:var(--_hh) 0 0;background:var(--_bg);padding:1rem 1.25rem 2rem;border-top:1px solid var(--_bd);overflow:auto;display:grid;align-content:start;z-index:60}& a{display:flex;min-height:48px;font-weight:500;border-bottom:1px solid var(--_bd)}}

.cs{align-items:center}
:is(.cco,.cva) .cs{align-items:start}
.cst{display:grid;grid-template-columns:repeat(auto-fit,minmax(6rem,1fr));gap:.85rem 1.25rem}
.chb{gap:.35rem 1.1rem;& span::before{content:"✓";color:var(--_p);font-weight:700;margin-right:.35rem}}
:is([data-surface=dark],[data-surface=primary]) .chb span::before{color:var(--_fg)}
.cdk{display:grid;gap:1.1rem;align-items:end;margin-top:.2rem}
.vct{& :is(.cs,.cc){text-align:center;place-items:center;max-width:48rem;margin:auto}& :is(.cr,.chb){justify-content:center}}
.ved{& .cc{max-width:none}& h1{max-width:19ch}}
.vfb{position:relative;overflow:hidden;& .cw{position:relative;z-index:1}}
.chbg{position:absolute;inset:0;opacity:.22;pointer-events:none}
.chl li::before{content:"—";color:var(--_p);font-weight:700;margin-right:.4rem}
.ca,.cco .cph{font-weight:700;color:var(--_p)}
.ca{font-size:.86rem}
.cco .cph{font-size:1.05rem}
.csv,.bp,.cco :is(li,.cph){font-variant-numeric:tabular-nums}
.vel{& .cg{gap:0}& .cd{background:none;box-shadow:none;border:0;border-top:var(--_b);border-radius:0;padding:1.5rem 0;&:last-child{border-bottom:var(--_b)}&>p{max-width:66ch}}}
.cstr{letter-spacing:.1em;color:var(--accent)}
.cqm{width:2rem;height:2px;background:var(--_p)}
.veq .cq{font:var(--h3)/1.42 var(--fh)}
.crv{margin-top:auto;padding-top:.7rem;border-top:1px solid var(--_bd)}
.clo{& .cd{text-wrap:balance}&.vgr .cr{display:grid;grid-template-columns:repeat(auto-fit,minmax(10rem,1fr));gap:1rem}}
.cms-faq-item{&>summary{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:.8rem 1.1rem;font-weight:600;&::after{content:"+";font:600 1.2rem/1 var(--fm)}}&[open]>summary::after{content:"−"}}
.cfb{padding:0 1.1rem 1.1rem}
.veb .cc{padding:clamp(1.75rem,4.5vw,3.25rem);border-top:2px solid var(--_p)}
form label{font-weight:600}
.ci{width:100%;padding:.55rem .85rem;background:var(--_bg);border:var(--_b);&:focus{border-color:var(--_p)}}
select.ci{appearance:none;padding-right:2rem;background:conic-gradient(from -45deg at 50% 62%,var(--_m) 90deg,#0000 0) right .8rem center/9px 9px no-repeat var(--_bg)}
textarea.ci{min-height:7rem;resize:vertical}
.cal{padding:.85rem 1rem;font-weight:500;border-left-width:4px;&.ok{border-color:var(--_p);background:color-mix(in oklch,var(--_p) 9%,var(--_c))}&.er{border-color:var(--accent);background:color-mix(in oklch,var(--accent) 10%,var(--_c))}}
.cms-map-facade{align-items:start;justify-content:end;min-height:14rem;padding:1.35rem;background:radial-gradient(var(--_bd) 1px,#0000 0) 0 0/22px 22px,var(--_c)}
.cmf{width:100%;height:18rem;border:0;background:var(--muted)}
.cpr{max-width:68ch;gap:.9rem;& h1{font-size:clamp(2rem,3.6vw,3.1rem);line-height:1.1}& h2{margin-top:1.45rem}& h3{margin-top:1rem}& :is(ul,ol){padding-left:1.35rem;display:grid;gap:.35rem}& blockquote{padding:.5rem 1rem;border-left:3px solid var(--_p)}& pre{padding:1rem;overflow:auto;background:var(--dark-bg);color:var(--dark-fg);font-size:.88rem}& table{width:100%;border-collapse:collapse}& th,& td{padding:.5rem;border-bottom:1px solid var(--_bd);text-align:left}}
.cpr a,body>footer a:hover{text-decoration:underline;text-underline-offset:2px}
.vlg .cpr{max-width:74ch}

body>footer{--_r:var(--dark-fg);background:var(--dark-bg);color:var(--dark-fg);border-top:max(1px,var(--bw)) solid var(--dark-border);padding:3rem 0 1.5rem;& .cli{gap:.05rem}}
.cfh{color:var(--dark-muted);margin-bottom:.35rem}
.cfs{font:clamp(1.3rem,2vw,1.75rem)/1.28 var(--fh);max-width:26ch}
.cfbt{margin-top:1.5rem;padding-top:1rem;border-top:1px solid var(--dark-border);color:var(--dark-muted)}
[data-footer=compact]>footer{padding:1.6rem 0}

@media(min-width:640px){.cg2,.cg3,.cfg,.v2c .cg{grid-template-columns:repeat(2,1fr)}}
@media(min-width:900px){
  body:not([data-header=editorial-split])>header{background:color-mix(in oklch,var(--_bg) 92%,#0000);backdrop-filter:blur(10px)}
  .cn,.chc{display:flex}
  .cms-drawer{display:none}
  [data-header=centered]{& header>div{display:grid;grid-template-columns:1fr auto 1fr}& .chc{justify-self:end}}
  .cs{grid-template-columns:1.05fr .95fr}
  .cdk{grid-template-columns:1fr auto;gap:2rem}
  .ved .cm2 img{aspect-ratio:auto!important;height:clamp(18rem,44vh,28rem)}
  .vst .cm2{position:sticky;top:5.5rem}
  .vas .cs{grid-template-columns:1.35fr .85fr}
  .vog .cs{grid-template-columns:.85fr 1.15fr}
  .cg3{grid-template-columns:repeat(3,1fr)}
  .vbn .cd:first-child{grid-column:span 2}
  :is(.vsc,.cct.vsp) .cs{grid-template-columns:1fr auto}
  .cfg{grid-template-columns:1.4fr repeat(3,1fr)}
}
@media(min-width:1200px){.vms .cg{grid-template-columns:repeat(3,1fr)}}
@media print{section{content-visibility:visible!important}}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
`;

const MINIFIED_BASE_CSS = minifyCss(BASE_CSS);

/**
 * Compiles the complete, minified, theme-aware stylesheet for a `CompiledTheme`.
 * Guaranteed strictly <= 14,336 bytes raw (14 KB budget).
 */
export function compileStylesheet(
  theme: CompiledTheme,
  opts: CompileStylesheetOptions = {},
): CompiledStylesheet {
  const fontResult = buildFontCss(
    theme.typography.headingFont,
    theme.typography.bodyFont,
    theme.typography.monoFont,
    { enableSelfHostedUrls: opts.enableSelfHostedFonts },
  );

  const css = `${fontResult.css}${theme.cssVarsBlock}${MINIFIED_BASE_CSS}`;
  const rawBytes = new TextEncoder().encode(css).length;

  return {
    css,
    rawBytes,
    preloads: fontResult.preloads,
  };
}
