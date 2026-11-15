import { createGenerator } from "@unocss/core";
import type { UserConfig } from "@unocss/core";
import { presetWind3 } from "unocss";

/**
 * UnoCSS 採「執行時動態產生」：每個 HTML 回應掃描用到的 class，只產生需要的 CSS，
 * 不經過事先編譯的產物檔（規劃書 §5.3）。
 */

const RESET_CSS = `
*,*::before,*::after{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;line-height:1.6;color:#1f2937;background:#f6f7f9}
[x-cloak]{display:none!important}
a{color:inherit;text-decoration:none}
table{border-collapse:collapse}
th{text-align:left;font-weight:600}
h1,h2,h3,h4,p,pre,ul,ol{margin:0}
button{font:inherit}
`;

const TABLE_CSS = `
table th{padding:.75rem 1rem;font-size:.75rem;font-weight:600;color:#6b7280;border-bottom:1px solid #e5e7eb;white-space:nowrap}
table td{padding:.75rem 1rem;font-size:.875rem;border-bottom:1px solid #f1f2f4;vertical-align:middle}
table tbody tr:last-child td{border-bottom:0}
table tbody tr:hover{background:#fafbfc}
`;

const config: UserConfig = {
  presets: [presetWind3()],
  theme: {
    colors: {
      "base-100": "#ffffff",
      "base-200": "#f1f2f4",
      "base-300": "#e5e7eb",
      "base-content": "#1f2937",
      primary: "#2563eb",
      "primary-content": "#ffffff",
      success: "#059669",
      warning: "#d97706",
      error: "#dc2626",
      neutral: "#64748b",
      info: "#0284c7",
    },
  },
  shortcuts: [
    // ---- button ----
    [
      "btn",
      "inline-flex items-center justify-center gap-1.5 rounded-lg border border-transparent px-3 py-2 text-sm font-medium cursor-pointer transition-colors select-none disabled:opacity-40 disabled:cursor-not-allowed",
    ],
    ["btn-primary", "bg-primary text-primary-content hover:bg-blue-700"],
    ["btn-error", "bg-error text-white hover:bg-red-700"],
    ["btn-ghost", "bg-transparent hover:bg-base-200"],
    ["btn-outline", "border-base-300 bg-transparent hover:bg-base-200"],
    ["btn-sm", "px-2.5 py-1.5 text-xs"],
    ["btn-xs", "px-2 py-1 text-[11px]"],
    // ---- card ----
    ["card", "rounded-xl bg-base-100"],
    ["card-body", "p-5"],
    // ---- badge ----
    ["badge", "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium"],
    ["badge-sm", "px-2 py-0 text-[11px]"],
    ["badge-success", "bg-emerald-100 text-emerald-700"],
    ["badge-warning", "bg-amber-100 text-amber-700"],
    ["badge-error", "bg-red-100 text-red-700"],
    ["badge-neutral", "bg-slate-100 text-slate-600"],
    ["badge-primary", "bg-blue-100 text-blue-700"],
    ["badge-ghost", "bg-base-200 text-base-content/70"],
    // ---- table ----
    ["table", "w-full text-left text-sm"],
    // ---- alert ----
    ["alert", "flex items-start gap-2 rounded-lg px-4 py-3 text-sm"],
    ["alert-error", "bg-red-50 text-red-700"],
    ["alert-success", "bg-emerald-50 text-emerald-700"],
    ["alert-warning", "bg-amber-50 text-amber-700"],
    // ---- form controls ----
    ["input", "w-full rounded-lg border border-base-300 bg-base-100 px-3 py-2 text-sm outline-none focus:border-primary"],
    ["input-bordered", ""],
    ["input-sm", "px-2.5 py-1.5 text-xs"],
    ["select", "w-full rounded-lg border border-base-300 bg-base-100 px-3 py-2 text-sm outline-none focus:border-primary"],
    ["select-bordered", ""],
    ["select-sm", "px-2.5 py-1.5 text-xs"],
    ["textarea", "w-full rounded-lg border border-base-300 bg-base-100 px-3 py-2 text-sm outline-none focus:border-primary"],
    ["textarea-bordered", ""],
    ["textarea-sm", "px-2.5 py-1.5 text-xs"],
    ["checkbox", "h-4 w-4 rounded border-base-300 accent-blue-600"],
    ["checkbox-sm", "h-3.5 w-3.5"],
    ["checkbox-primary", "accent-blue-600"],
    ["file-input", "block w-full text-xs"],
    ["file-input-bordered", "rounded-lg border border-base-300 bg-base-100"],
    ["file-input-sm", "text-xs"],
    ["progress", "h-2 w-full overflow-hidden rounded-full accent-blue-600"],
    ["progress-primary", "accent-blue-600"],
    ["progress-warning", "accent-amber-500"],
    ["progress-error", "accent-red-600"],
    ["label", "block"],
    ["label-text", "block text-xs font-medium text-base-content/70"],
    ["form-control", "block space-y-1"],
    // ---- shell（左側選單 / 右側對話） ----
    ["shell-sidebar", "fixed inset-y-0 left-0 z-50 w-60 overflow-y-auto border-r border-base-300 bg-base-100 p-3"],
    ["shell-chat", "fixed inset-y-0 right-0 z-50 flex w-80 max-w-full flex-col border-l border-base-300 bg-base-100 shadow-xl"],
    ["nav-link", "block rounded-lg px-3 py-2 text-sm font-medium text-base-content/70 hover:bg-base-200"],
    ["nav-link-active", "block rounded-lg px-3 py-2 text-sm font-medium bg-primary text-primary-content"],
  ],
  // Alpine 動態切換的 class 不在 HTML 字面中，需明確保留。
  safelist: [
    "translate-x-0",
    "-translate-x-full",
    "translate-x-full",
    "hidden",
    "block",
    "pr-[22rem]",
    "lg:pr-[22rem]",
  ],
  preflights: [
    { getCSS: () => RESET_CSS },
    { getCSS: () => TABLE_CSS },
  ],
};

let generatorPromise: ReturnType<typeof createGenerator> | null = null;

function generator() {
  if (!generatorPromise) generatorPromise = createGenerator(config);
  return generatorPromise;
}

const cache = new Map<string, string>();
const CACHE_LIMIT = 100;

function fingerprint(html: string): string {
  let hash = 0;
  for (let index = 0; index < html.length; index += 1) {
    hash = (hash * 31 + html.charCodeAt(index)) | 0;
  }
  return `${html.length}:${hash}`;
}

/** 掃描 HTML 內的 class，回傳這次回應需要的 CSS。 */
export async function unoCssFor(html: string): Promise<string> {
  const key = fingerprint(html);
  const cached = cache.get(key);
  if (cached) return cached;

  const uno = await generator();
  const { css } = await uno.generate(html, { preflights: true });

  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, css);
  return css;
}
