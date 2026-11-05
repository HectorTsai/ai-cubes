import { SafeHtml } from "./html.ts";
import type { User } from "./auth.ts";

export interface Ctx {
  req: Request;
  url: URL;
  params: Record<string, string>;
  user: User | null;
  query: URLSearchParams;
  form: FormData | null;
}

export type Handler = (ctx: Ctx) => Promise<Response | SafeHtml> | Response | SafeHtml;

export interface Route {
  method: string;
  path: string;
  handler: Handler;
}

export function get(path: string, handler: Handler): Route {
  return { method: "GET", path, handler };
}

export function post(path: string, handler: Handler): Route {
  return { method: "POST", path, handler };
}

export function match(
  routes: Route[],
  method: string,
  pathname: string,
): { route: Route; params: Record<string, string> } | null {
  for (const route of routes) {
    if (route.method !== method) continue;
    const params = matchPath(route.path, pathname);
    if (params) return { route, params };
  }
  return null;
}

function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  if (pattern === pathname) return {};
  const pSeg = pattern.split("/").filter(Boolean);
  const uSeg = pathname.split("/").filter(Boolean);
  if (pSeg.length !== uSeg.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pSeg.length; i++) {
    const p = pSeg[i]!;
    const u = uSeg[i]!;
    if (p.startsWith(":")) params[p.slice(1)] = decodeURIComponent(u);
    else if (p !== u) return null;
  }
  return params;
}

export function htmlResponse(body: SafeHtml | string, init?: ResponseInit): Response {
  const value = body instanceof SafeHtml ? body.value : body;
  return new Response(value, {
    ...init,
    headers: { "content-type": "text/html; charset=utf-8", ...(init?.headers ?? {}) },
  });
}

/** 重定向，可附带 Set-Cookie。 */
export function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 303, headers });
}

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}
