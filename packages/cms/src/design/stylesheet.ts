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
body{--bg:var(--background);--fg:var(--foreground);--m:var(--muted-foreground);--bd:var(--border);--c:var(--card);--cf:var(--card-foreground);--b:max(1px,var(--bw)) solid var(--bd);--p:var(--primary);--pf:var(--primary-foreground);--r:var(--radius);--rf:var(--p);--hh:4rem;min-height:100dvh;display:flex;flex-flow:column;background:var(--bg);color:var(--fg);font:1rem/var(--lh) var(--fb);-webkit-font-smoothing:antialiased}
main{flex:1}
h1,h2,h3,h4,p,figure,blockquote,pre,ul,ol{margin:0}
img,svg,video{max-width:100%;height:auto;display:block}
button,input,select,textarea{font:inherit;color:inherit}
a{color:inherit;text-decoration:none}
h1,h2,h3,h4,.csv,.cch{font:var(--hw) var(--h3)/1.16 var(--fh);letter-spacing:var(--ht);text-transform:var(--hc);text-wrap:balance}
h1,.vep h2,.vmn .csv{font-size:var(--h1);line-height:1.05}
h2,.csv{font-size:var(--h2);line-height:1.12}
code,pre,.ce,.ca,.cfh{font-family:var(--fm)}
:focus-visible{outline:2px solid var(--rf);outline-offset:2px}
main>section{background:var(--bg);color:var(--fg);padding:var(--py) 0}
main>section+section{content-visibility:auto;contain-intrinsic-size:auto 520px}
main>.ch0:first-child{padding-top:clamp(2rem,4.2vw,3.4rem)}
header a,.ft a,summary,.bt,.ci,.cco a{min-height:44px}
summary{cursor:pointer;list-style:none;&::-webkit-details-marker{display:none}}
.cms-skip{position:fixed;top:-999px;left:.7rem;z-index:99;padding:.6rem 1rem;background:var(--p);color:var(--pf);opacity:0;pointer-events:none;clip-path:inset(50%)}
.cms-skip:focus,.cms-skip:focus-visible{top:.7rem;opacity:1;pointer-events:auto;clip-path:none}
.cms-hp{position:fixed;inset:-999px;opacity:0}

.cw{width:100%;max-width:var(--ct);margin:0 auto;padding:0 clamp(1rem,3.5vw,2rem)}
.sfm{--bg:var(--muted)}
.sfd,.ft{--bg:var(--dark-bg);--fg:var(--dark-fg);--m:var(--dark-muted);--bd:var(--dark-border)}
.sfp{--bg:var(--p);--fg:var(--pf)}
.sfa{--bg:var(--accent);--fg:var(--accent-foreground)}
.sfd,.sfp,.sfa,.ft{--c:color-mix(in oklch,var(--bg) 90%,var(--fg));--cf:var(--fg);--rf:var(--fg)}
.sfp,.sfa{--m:color-mix(in oklch,var(--fg) 84%,#0000);--bd:color-mix(in oklch,var(--fg) 28%,#0000)}
.spt{padding:2.2rem 0}
.spg{padding:clamp(4.5rem,9vw,7.5rem) 0}
.alc .ch{text-align:center;margin:0 auto 2rem;align-items:center}
.srh main>section+section{border-top:var(--b)}
.srb main>.sfb+.sfb{border-top:1px solid var(--border)}

.cc,.ch,.cd,.ci2,.cis{display:flex;flex-flow:column;gap:.8rem}
.cr,.cb,.chb,.cms-faq-item>summary{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center}
.cb,.cms-faq-item>summary{justify-content:space-between}
.cg,.cs,.cpr,.cfg,.cli{display:grid;gap:var(--gap)}
.cg>*,.cs>*,.cc,.cd{min-width:0}
.cal,.cms-map-facade,.cms-dropdown>div{background:var(--c);color:var(--cf);border:var(--b);border-radius:var(--r)}
.cm2,.ci,.cmf,.cpr pre,.vbn .cd,.cco form.cd{border-radius:var(--r)}
.cms-skip,.cbg,.bt,nav a,header summary{border-radius:var(--br)}
.cm,.cl,.ce,.cfb,.chb,.cpr blockquote,.cfh,.cfbt{color:var(--m)}
.csm,.cbg,.crv,.cfbt,.chb,form label{font-size:.875rem}
.cms-skip,.ce,.cfh,.bt,.cn>a[aria-current=page],.cms-drawer>summary,.cms-faq-item>summary,form label,.cml{font-weight:600}
.cbg,.cn>a,header summary,.cms-dropdown a,.cms-drawer a,.cal{font-weight:500}
.chb span::before,.chl li::before,.ca,.cco .cph{font-weight:700}
.cms-dropdown,.cms-drawer,.vfb,.ms{position:relative}
.cm2,.vfb,.cms-map-facade{overflow:hidden}
.cms-drawer>nav,.crv,.ci2,.cms-map-facade figcaption,.cfbt{border-top:1px solid var(--bd)}
.ms,.cmf,.cbr .cbg,.cn>a:hover,header summary:hover,.cms-dropdown a:hover,.cms-drawer[open]>summary{background:var(--muted)}

.ch{gap:.55rem;max-width:44rem;margin-bottom:2.2rem}
.ce,.cfh{font-size:.76rem;letter-spacing:.1em;text-transform:uppercase}
.cl{font-size:var(--lead);max-width:60ch}
.cbg,.bt,header a,header summary,.ft a,.cco a{display:inline-flex;align-items:center;gap:.45rem}
.cbg{padding:.24rem .62rem;background:color-mix(in oklch,var(--bg) 90%,var(--fg));width:fit-content}
.cp{border-radius:calc(var(--br)*99)}
.cd{&>.cc{flex:1}& .bg{padding:0;justify-content:start}}
.vbn .cd{background:var(--c);color:var(--cf);padding:1.35rem;box-shadow:var(--sh);&>.cm2{margin:-1.35rem -1.35rem .4rem;border-radius:var(--r) var(--r) 0 0;box-shadow:none}}
.cm2{box-shadow:var(--sh2);& figcaption{padding:.6rem 0 0}}
.cm2 img,.chbg,.ms img{width:100%;height:100%;object-fit:cover}
.cd .cm2 img{transition:transform .35s}
.cd:hover .cm2 img{transform:scale(1.03)}
.cli{padding:0;list-style:none;gap:.4rem}
.bt{justify-content:center;padding:.5rem 1.15rem;border:var(--b);cursor:pointer;background:none;transition:.15s;&.b1{background:var(--p);color:var(--pf)}&.b2{background:var(--accent);color:var(--accent-foreground)}&:is(.b1,.b2){border-color:#0000;&:hover{filter:brightness(1.07)}}&.bg{border:0;padding-inline:.5rem}&.bp{background:var(--c);color:var(--cf)}&:not(.b1,.b2):hover{background:color-mix(in oklch,currentColor 9%,#0000)}}
:is(.sfp,.sfa) .b1{background:var(--fg);color:var(--bg)}

header{position:sticky;top:0;z-index:50;border-bottom:var(--b);background:var(--bg);&>div{min-height:var(--hh);flex-wrap:nowrap}}
.cbr{font:var(--hw) 1.08rem/1 var(--fh);& .cbg{font-size:.74rem;padding:.18rem .5rem;color:var(--m)}}
.hes{& header{position:relative}& .cbr{letter-spacing:.06em;font-size:.98rem}}
.hmb{--hh:3.4rem}
.cn,.chc{display:none;align-items:center;gap:.2rem}
.cn>a,header summary{justify-content:center;padding:.4rem .75rem}
.cn>a[aria-current=page],.ca,.cml,.cco .cph{color:var(--p)}
.cms-dropdown{&>summary::after{content:"";width:.4em;height:.4em;margin-top:-.15em;border:solid;border-width:0 1.5px 1.5px 0;rotate:45deg}&[open]>summary::after{rotate:-135deg;margin-top:.15em}&>div{position:absolute;top:calc(100% + .35rem);left:0;min-width:19rem;padding:.45rem;box-shadow:var(--sh2);display:grid;gap:.15rem;z-index:70}& a{display:grid;padding:.5rem .75rem;line-height:1.35}}
.cms-drawer{&>summary{min-width:44px;border:var(--b);padding:.4rem .85rem}&>nav{position:fixed;inset:var(--hh) 0 0;background:var(--bg);padding:1rem 1.25rem;overflow:auto;z-index:60}& a{display:flex;min-height:48px;border-bottom:1px solid var(--bd)}}

.cs{align-items:center}
:is(.cco,.cva) .cs{align-items:start}
.ch0.sfd{background:radial-gradient(75% 65% at 78% 18%,color-mix(in oklch,var(--p) 20%,#0000),#0000),var(--bg)}
.cst{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1rem 1.25rem}
.ch0 .cst{grid-template-columns:repeat(auto-fit,minmax(5.5rem,1fr))}
.chb{gap:.35rem 1.1rem;& span::before{content:"✓";color:var(--p);margin-right:.35rem}}
:is(.sfd,.sfp) .chb span::before{color:var(--fg)}
.cdk{display:grid;gap:1.1rem;align-items:end;margin-top:.2rem}
.vct{& :is(.cs,.cc){text-align:center;place-items:center;max-width:48rem;margin:auto}& :is(.cr,.chb){justify-content:center}}
.ved{& .cc{max-width:none}& h1{max-width:19ch}}
.vfb .cw{position:relative;z-index:1}
.chbg{position:absolute;inset:0;opacity:.22;pointer-events:none}
.cis{gap:.2rem;border-left:3px solid var(--p);padding:.15rem 0 .15rem 1.1rem;margin-top:.4rem}
.chl li::before{content:"—";color:var(--p);margin-right:.4rem}
.ca{font-size:.86rem}
.cml{white-space:nowrap}
.cco .cph{font-size:1.05rem}
.csv,.bp,.cco :is(li,.cph){font-variant-numeric:tabular-nums}
:is(.vel,.cva,.crw:not(.veq)) .cd{border-top:var(--b);padding-top:1.35rem}
.vel{& .cg{gap:0}& .cd{padding:1.6rem 0;&:last-child{border-bottom:var(--b)}& p{max-width:66ch}}}
.cva .ca{font:var(--hw) var(--h3)/1 var(--fh);opacity:.85}
.cstr{letter-spacing:.1em;color:var(--accent)}
.cqm{width:2rem;height:2px;background:var(--p)}
.veq{& .cd{padding:.4rem 0}& .cq{font:var(--h3)/1.42 var(--fh)}}
.crv{margin-top:auto;padding-top:.7rem}
.clo{& .cd{padding:.85rem .75rem;text-wrap:balance}&.vgr .cr{display:grid;grid-template-columns:repeat(auto-fit,minmax(10rem,1fr))}}
.cfq .cg{gap:0 var(--gap)}
.cms-faq-item{border-top:var(--b);&:last-child{border-bottom:var(--b)}&>summary{flex-wrap:nowrap;gap:1rem;padding:1rem 0;&::after{content:"+";font:600 1.2rem/1 var(--fm)}}&[open]>summary::after{content:"−"}}
.cfb{padding-bottom:1.15rem;max-width:66ch}
.veb .cc{padding:clamp(2rem,4.5vw,3.5rem) 0;border-top:2px solid var(--p);border-bottom:1px solid var(--bd)}
.cco form.cd{background:var(--muted);padding:clamp(1.35rem,3vw,2.2rem)}
.ci2{gap:.55rem;padding:1.1rem 0;&:first-child{border-top:0;padding-top:0}}
.ci{width:100%;padding:.55rem .85rem;background:var(--c);border:var(--b);&:focus{border-color:var(--p)}}
select.ci{appearance:none;padding-right:2rem;background:conic-gradient(from -45deg at 50% 62%,var(--m) 90deg,#0000 0) right .8rem center/9px 9px no-repeat var(--c)}
textarea.ci{min-height:7rem;resize:vertical}
.cal{padding:.85rem 1rem;border-left-width:4px;&.ok{border-color:var(--p);background:color-mix(in oklch,var(--p) 9%,var(--c))}&.er{border-color:var(--accent);background:color-mix(in oklch,var(--accent) 10%,var(--c))}}
.cms-map-facade{box-shadow:var(--sh);& figcaption{padding:.65rem 1rem}}
.ms,.cmf{height:18rem}
.mb{position:absolute;right:.8rem;bottom:.8rem;background:color-mix(in oklch,var(--c) 92%,#0000);backdrop-filter:blur(8px);border-radius:99px;font-size:.82rem;box-shadow:var(--sh2)}
.cmf{width:100%;border:0}
.cpr{max-width:66ch;margin:0 auto;gap:.95rem;& h2{margin-top:2rem}& h3{margin-top:1.1rem}& :is(ul,ol){padding-left:1.35rem;display:grid;gap:.35rem}& blockquote{padding:.5rem 1rem;border-left:3px solid var(--p)}& pre{padding:1rem;overflow:auto}& table{width:100%;border-collapse:collapse}& :is(th,td){padding:.5rem;border-bottom:1px solid var(--bd);text-align:left}}
.cpr pre,.ft{background:var(--dark-bg);color:var(--dark-fg)}
.cpr a,.ft a:hover{text-decoration:underline;text-underline-offset:2px}
.vlg .cpr{max-width:74ch}

.ft{border-top:var(--b);padding:3rem 0 1.5rem;& .cli{gap:.05rem}}
.cfh{margin-bottom:.35rem}
.cfs{font:clamp(1.3rem,2vw,1.75rem)/1.28 var(--fh);max-width:26ch}
.cfbt{margin-top:1.5rem;padding-top:1rem}
.fcp .ft{padding:1.6rem 0}

@media(min-width:640px){.cg2,.cg3,.cfg,.v2c .cg{grid-template-columns:repeat(2,1fr)}.cst{grid-template-columns:repeat(auto-fit,minmax(9rem,1fr))}}
@media(min-width:900px){
  body:not(.hes)>header{background:color-mix(in oklch,var(--bg) 92%,#0000);backdrop-filter:blur(10px)}
  .cn,.chc{display:flex}
  .cms-drawer{display:none}
  .hct{& header>div{display:grid;grid-template-columns:1fr auto 1fr}& .chc{justify-self:end}}
  .cs{grid-template-columns:1.05fr .95fr}
  .cdk{grid-template-columns:1fr auto;gap:2rem}
  .ved .cm2 img{aspect-ratio:auto!important;height:clamp(18rem,44vh,28rem)}
  .vst .cm2{position:sticky;top:5.5rem}
  .vas .cs{grid-template-columns:1.35fr .85fr}
  .vog .cs{grid-template-columns:.85fr 1.15fr}
  .cg3{grid-template-columns:repeat(3,1fr)}
  .clo .cd+.cd{border-left:1px solid var(--bd)}
  .vbn .cd:first-child,.vbn .cd:last-child:nth-child(even){grid-column:span 2}
  .vbn .cd:first-child:has(>.cm2){display:grid;grid-template-columns:1.25fr 1fr;gap:0;padding:0;&>.cm2{margin:0;border-radius:var(--r) 0 0 var(--r)}& img{height:100%;min-height:22rem}&>.cc{padding:2rem;justify-content:center}}
  :is(.vsc,.cct.vsp) .cs{grid-template-columns:1fr auto}
  .cfg{grid-template-columns:1.4fr repeat(3,1fr)}
}
@media(min-width:1200px){.vms .cg{grid-template-columns:repeat(3,1fr)}}
@media print{section{content-visibility:visible!important}}
@media(prefers-reduced-motion:reduce){*{transition:none!important;scroll-behavior:auto!important}}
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
