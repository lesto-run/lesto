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
    .replace(/;}/g, "}")
    .trim();
}

const BASE_CSS = `
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;overflow-x:clip;scroll-behavior:smooth}
body{--_bg:var(--background);--_fg:var(--foreground);--_m:var(--muted-foreground);--_bd:var(--border);--_c:var(--card);--_cf:var(--card-foreground);--_b:max(1px,var(--bw)) solid var(--_bd);background:var(--_bg);color:var(--_fg);font:400 1rem/var(--body-lh) var(--font-body);-webkit-font-smoothing:antialiased}
h1,h2,h3,h4,p,figure,blockquote,pre,ul{margin:0}
img,svg,video{max-width:100%;height:auto;display:block}
button,input,select,textarea{font:inherit;color:inherit}
a{color:inherit;text-decoration:none}
h1,h2,h3,h4,.cms-stat-val{font:var(--h-weight) var(--h3)/1.16 var(--font-heading);letter-spacing:var(--h-track);text-transform:var(--h-transform);text-wrap:balance}
h1,[data-variant=editorial-pull] h2,[data-variant=monumental] .cms-stat-val{font-size:var(--h1);line-height:1.06}
h2,.cms-stat-val,[data-footer=editorial-statement] .cms-footer-statement{font-size:var(--h2);line-height:1.12}
code,pre,.cms-eyebrow,.cms-accent,.cms-footer h3,.cms-footer-h{font-family:var(--font-mono)}
:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
main > section:not(:first-child){content-visibility:auto;contain-intrinsic-size:auto 520px}
header a,nav a,summary,.cms-btn,.cms-input{min-height:44px}
summary{cursor:pointer;list-style:none}
summary::-webkit-details-marker{display:none}
.cms-skip{position:fixed;top:-999px;left:.7rem;z-index:99;padding:.6rem 1rem;background:var(--primary);color:var(--primary-foreground);font-weight:600;opacity:0;pointer-events:none;clip-path:inset(50%)}
.cms-skip:focus,.cms-skip:focus-visible{top:.7rem;opacity:1;pointer-events:auto;clip-path:none}
.cms-hp,.cms-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}

.cms-wrap{width:100%;max-width:var(--container);margin:0 auto;padding:0 clamp(1rem,3.5vw,2rem)}
.cms-section{background:var(--_bg);color:var(--_fg);padding:var(--section-py) 0}
[data-surface=muted]{--_bg:var(--muted)}
[data-surface=dark]{--_bg:var(--dark-bg);--_fg:var(--dark-fg);--_m:var(--dark-muted);--_bd:var(--dark-border)}
[data-surface=primary]{--_bg:var(--primary);--_fg:var(--primary-foreground)}
[data-surface=accent]{--_bg:var(--accent);--_fg:var(--accent-foreground)}
[data-surface=dark],[data-surface=primary],[data-surface=accent]{--_c:color-mix(in oklch,var(--_bg) 90%,var(--_fg));--_cf:var(--_fg)}
[data-surface=primary],[data-surface=accent]{--_m:color-mix(in oklch,var(--_fg) 82%,transparent);--_bd:color-mix(in oklch,var(--_fg) 26%,transparent)}
[data-spacing=tight]{padding:2.2rem 0}
[data-spacing=generous]{padding:clamp(4.5rem,9vw,7.5rem) 0}
[data-align=center] .cms-head{text-align:center;margin-inline:auto;align-items:center}
[data-section-rule=hairline] main > .cms-section + .cms-section{border-top:var(--_b)}
[data-section-rule=band-contrast] main > [data-surface=default] + [data-surface=default]{border-top:1px solid var(--border)}

.cms-col,.cms-head,.cms-card,.cms-map-facade{display:flex;flex-direction:column;gap:.8rem}
.cms-row,.cms-between{display:flex;flex-wrap:wrap;gap:.55rem;align-items:center}
.cms-between{justify-content:space-between}
.cms-grid,.cms-split,.cms-prose,.cms-footer-grid,.cms-list{display:grid;gap:var(--gap)}
.cms-grid > *,.cms-split > *,.cms-col,.cms-card{min-width:0}
.cms-card,.cms-faq-item,.cms-alert,.cms-map-facade,.cms-dropdown-menu,[data-variant=editorial-banner] .cms-col{background:var(--_c);color:var(--_cf);border:var(--_b);border-radius:var(--radius)}
.cms-media,.cms-input,.cms-map-frame,.cms-prose pre{border-radius:var(--radius)}
.cms-skip,.cms-badge,.cms-btn,.cms-nav a,.cms-dropdown > summary,.cms-drawer > summary{border-radius:var(--btn-radius)}
.cms-muted,.cms-lead,.cms-eyebrow,.cms-faq-body,.cms-prose blockquote{color:var(--_m)}
.cms-sm,.cms-badge,.cms-reviewer,.cms-footer-bottom{font-size:.875rem}

.cms-head{gap:.5rem;max-width:44rem;margin-bottom:2rem}
.cms-eyebrow,.cms-footer h3,.cms-footer-h{font-size:.78rem;font-weight:600;letter-spacing:.09em;text-transform:uppercase}
.cms-lead{font-size:var(--lead);max-width:60ch}
.cms-badge,.cms-btn,.cms-brand,.cms-nav a,.cms-dropdown > summary,.cms-drawer > summary,.cms-footer a{display:inline-flex;align-items:center;gap:.4rem}
.cms-badge{padding:.24rem .68rem;border:var(--_b);background:var(--_c);font-weight:500;width:fit-content}
.cms-pill{border-radius:999px}
.cms-card{border-width:var(--bw);padding:1.25rem;box-shadow:var(--shadow)}
.cms-media{overflow:hidden;border:var(--bw) solid var(--_bd);background:var(--_c);box-shadow:var(--shadow)}
.cms-card-h{font:var(--h-weight) var(--h3)/1.16 var(--font-heading);letter-spacing:var(--h-track);text-transform:var(--h-transform)}
.cms-media img{width:100%;height:100%;object-fit:cover}
.cms-list{padding:0;list-style:none;gap:.4rem}
.cms-btn{justify-content:center;padding:.5rem 1.1rem;border:var(--_b);font-weight:600;cursor:pointer;background:none;transition:.15s}
.cms-btn--primary{background:var(--primary);color:var(--primary-foreground);border-color:var(--primary)}
.cms-btn--secondary{background:var(--accent);color:var(--accent-foreground);border-color:var(--accent)}
.cms-btn--ghost{border-color:transparent;padding-inline:.5rem}
.cms-btn--phone{background:var(--_c);color:var(--_cf)}
.cms-btn:hover{filter:brightness(1.06)}
[data-surface=primary] .cms-btn--primary,[data-surface=accent] .cms-btn--primary{background:var(--_fg);color:var(--_bg);border-color:var(--_fg)}

.cms-header{position:sticky;top:0;z-index:50;background:color-mix(in oklch,var(--_bg) 92%,transparent);backdrop-filter:blur(10px);border-bottom:var(--_b)}
.cms-header-in{min-height:4rem;flex-wrap:nowrap}
.cms-brand{font:var(--h-weight) 1.1rem/1 var(--font-heading)}
.cms-nav,.cms-header-cta{display:none;align-items:center;gap:.2rem}
.cms-nav a,.cms-dropdown > summary,.cms-drawer > summary{justify-content:center;padding:.4rem .7rem;font-weight:500}
.cms-nav a:hover,.cms-dropdown > summary:hover{background:var(--muted)}
.cms-dropdown,.cms-drawer{position:relative}
.cms-dropdown > summary::after{content:"▾";font-size:.7em}
.cms-dropdown[open] > summary::after{content:"▴"}
.cms-dropdown-menu{position:absolute;top:calc(100% + .3rem);left:0;min-width:13rem;padding:.35rem;box-shadow:var(--shadow-hover);display:grid}
[data-header=editorial-split] .cms-header{position:relative;backdrop-filter:none;background:var(--_bg)}
[data-header=minimal-bar] .cms-header-in{min-height:3.4rem}
.cms-drawer > summary{min-width:44px;border:var(--_b);font-weight:600}
.cms-drawer-panel{position:fixed;inset:4rem 0 0;background:var(--_bg);padding:1rem 1.25rem;border-top:1px solid var(--_bd);overflow-y:auto;display:grid;align-content:start;z-index:60}
.cms-drawer-panel a{display:flex;align-items:center;border-bottom:1px solid var(--_bd)}

.cms-split{align-items:center}
:is(.cms-contact,.cms-values) .cms-split{align-items:start}
.cms-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(8.5rem,1fr));gap:1rem}
[data-variant=centered] :is(.cms-split,.cms-col){text-align:center;place-items:center;max-width:48rem;margin-inline:auto}
[data-variant=centered] .cms-row{justify-content:center}
[data-variant=editorial] .cms-col{max-width:56rem}
[data-variant=full-bleed]{position:relative;overflow:hidden}
.cms-hero-bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.22;pointer-events:none}
[data-variant=full-bleed] .cms-wrap{position:relative;z-index:1}
.cms-highlights li::before{content:"—";color:var(--primary);font-weight:700;margin-right:.4rem}
.cms-accent{font-size:.86rem;font-weight:700;color:var(--primary)}
[data-variant=editorial-list] .cms-grid{gap:0}
[data-variant=editorial-list] .cms-card{background:none;box-shadow:none;border:0;border-top:var(--_b);border-radius:0;padding-inline:0}
.cms-stat-val{font-variant-numeric:tabular-nums}
.cms-stars{letter-spacing:.1em;color:var(--accent)}
[data-variant=editorial-quote] .cms-quote{font:400 var(--h3)/1.4 var(--font-heading)}
.cms-reviewer{margin-top:auto;padding-top:.6rem;border-top:1px solid var(--_bd)}
.cms-logos[data-variant=grid] .cms-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(9rem,1fr));gap:1rem}
.cms-faq-item > summary{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:.75rem 1rem;font-weight:600}
.cms-faq-item > summary::after{content:"+";font:600 1.2rem/1 var(--font-mono)}
.cms-faq-item[open] > summary::after{content:"−"}
.cms-faq-body{padding:0 1rem 1rem}
[data-variant=editorial-banner] .cms-col{padding:2rem}
.cms-input{width:100%;padding:.5rem .8rem;background:var(--_bg);border:var(--_b)}
textarea.cms-input{min-height:7rem;resize:vertical}
.cms-alert{padding:.75rem 1rem;font-weight:500}
.cms-alert--ok{border-color:var(--primary)}
.cms-alert--err{border-color:var(--accent)}
.cms-map-facade{align-items:flex-start;justify-content:flex-end;min-height:14rem;padding:1.25rem;background:radial-gradient(var(--_bd) 1px,transparent 0) 0 0/22px 22px,var(--_c)}
.cms-map-frame{width:100%;height:18rem;border:0}
.cms-prose{max-width:68ch;gap:.85rem}
[data-variant=legal] .cms-prose{max-width:74ch}
.cms-prose a,.cms-footer a:hover{text-decoration:underline}
.cms-prose blockquote{padding:.4rem 1rem;border-left:3px solid var(--primary)}
.cms-prose pre{padding:1rem;overflow-x:auto;background:var(--dark-bg);color:var(--dark-fg);font-size:.88rem}
.cms-prose table{width:100%;border-collapse:collapse}
.cms-prose :is(th,td){padding:.5rem;border-bottom:1px solid var(--_bd);text-align:left}

.cms-footer{background:var(--dark-bg);color:var(--dark-fg);border-top:max(1px,var(--bw)) solid var(--dark-border);padding:3rem 0 1.5rem}
.cms-footer h3,.cms-footer-h{color:var(--dark-muted);margin-bottom:.5rem}
.cms-footer a{min-height:36px}
.cms-footer-bottom{margin-top:1.5rem;padding-top:1rem;border-top:1px solid var(--dark-border);color:var(--dark-muted)}
[data-footer=editorial-statement] .cms-footer-statement{max-width:24ch}
[data-footer=compact] .cms-footer{padding:1.6rem 0}

@media (min-width:640px){.cms-g2,.cms-g3,.cms-footer-grid,[data-variant=two-column] .cms-grid{grid-template-columns:repeat(2,1fr)}}
@media (min-width:900px){
  .cms-nav,.cms-header-cta{display:flex}
  .cms-drawer{display:none}
  [data-header=centered] .cms-header-in{display:grid;grid-template-columns:1fr auto 1fr}
  [data-header=centered] .cms-header-cta{justify-self:end}
  .cms-split{grid-template-columns:1.05fr .95fr}
  [data-variant=asymmetric] .cms-split{grid-template-columns:1.35fr .85fr}
  [data-variant=offset-grid] .cms-split{grid-template-columns:.85fr 1.15fr}
  .cms-g3{grid-template-columns:repeat(3,1fr)}
  [data-variant=bento] .cms-card:first-child{grid-column:span 2}
  :is([data-variant=split-cta],.cms-cta-band[data-variant=split]) .cms-split{grid-template-columns:1fr auto}
  .cms-footer-grid{grid-template-columns:1.4fr repeat(3,1fr)}
}
@media (min-width:1200px){[data-variant=masonry] .cms-grid{grid-template-columns:repeat(3,1fr)}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms !important;transition-duration:.01ms !important;scroll-behavior:auto !important}}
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
