import { html, SafeHtml } from "../html.ts";

export const LESSON_KIND_META: Record<string, { label: string; icon: string; accent: string; skill: string }> = {
  vocab: { label: "单词记忆", icon: "🃏", accent: "#f97316", skill: "vocab" },
  grammar: { label: "语法练习", icon: "✏️", accent: "#3b82f6", skill: "grammar" },
  listening: { label: "听力训练", icon: "🎧", accent: "#8b5cf6", skill: "listening" },
  speaking: { label: "口语跟读", icon: "🎤", accent: "#10b981", skill: "speaking" },
};

export const SKILL_LABEL: Record<string, string> = {
  vocab: "单词记忆",
  grammar: "语法练习",
  listening: "听力训练",
  speaking: "口语跟读",
};

export function langMeta(code: string): { name: string; flag: string; accent: string; speechCode: string } | undefined {
  return LANG_INDEX[code];
}

const LANG_INDEX: Record<string, { name: string; flag: string; accent: string; speechCode: string }> = {};

export function registerLangs(list: { code: string; name: string; flag: string; accent: string; speechCode: string }[]) {
  for (const l of list) LANG_INDEX[l.code] = { name: l.name, flag: l.flag, accent: l.accent, speechCode: l.speechCode };
}

export function levelBadge(level: string): SafeHtml {
  return html`<span class="level-pill" data-level="${level}">${level}</span>`;
}

export function progressBar(pct: number, accent = "var(--brand)"): SafeHtml {
  const v = Math.max(0, Math.min(100, Math.round(pct)));
  return html`<span class="progress"><span class="progress-fill" style="width:${v}%;background:${accent}"></span></span>`;
}

export function statCard(icon: string, value: string | number, label: string, sub = "", accent = "var(--brand)"): SafeHtml {
  return html`<div class="stat-card" style="--accent:${accent}">
    <div class="stat-icon">${icon}</div>
    <div class="stat-value">${value}</div>
    <div class="stat-label">${label}</div>
    ${sub ? html`<div class="stat-sub">${sub}</div>` : null}
  </div>`;
}

export function ring(pct: number, label: string, accent: string): SafeHtml {
  const v = Math.max(0, Math.min(100, Math.round(pct)));
  return html`<div class="ring" style="--pct:${v};--ring-accent:${accent}">
    <div class="ring-inner"><span class="ring-num">${v}%</span></div>
    <div class="ring-label">${label}</div>
  </div>`;
}
