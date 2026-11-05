/**
 * 极简的安全 HTML 模板工具（零依赖）。
 * 默认转义所有插值，只有显式调用 raw() 才输出原始 HTML。
 */

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (ch) => ESCAPES[ch]!);
}

/** 标记为已安全的 HTML，渲染时不再转义。 */
export class SafeHtml {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString(): string {
    return this.value;
  }
}

/** 显式输出原始 HTML（用于嵌套已渲染的片段）。 */
export function raw(value: string): SafeHtml {
  return new SafeHtml(value);
}

function render(value: unknown): string {
  if (value === null || value === undefined || value === false || value === true) return "";
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(render).join("");
  if (typeof value === "object" && "value" in (value as object)) {
    const maybe = value as SafeHtml;
    if (typeof maybe.value === "string" && value.constructor === SafeHtml) return maybe.value;
  }
  return escapeHtml(value);
}

/** 标签模板：html`<p>${userInput}</p>` */
export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  let out = strings[0]!;
  for (let i = 0; i < values.length; i++) {
    out += render(values[i]) + strings[i + 1]!;
  }
  return new SafeHtml(out);
}

/** 拼接多个片段。 */
export function join(parts: unknown[], sep = ""): SafeHtml {
  return new SafeHtml(parts.map(render).join(sep));
}
