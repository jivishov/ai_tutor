import { isAbsolute, relative, resolve } from "node:path";

export function isUnsafeStaticRequestTarget(rawUrl: string, webRoot: string): boolean {
  let decoded = rawUrl.split("?", 1)[0] ?? "/";
  for (let pass = 0; pass < 3; pass += 1) {
    if (decoded.includes("\0") || decoded.includes("\\") || /%(?:00|2f|5c)/i.test(decoded)) return true;
    const segments = decoded.split(/[\\/]/);
    if (segments.some((segment) => segment === "..")) return true;
    let next: string;
    try { next = decodeURIComponent(decoded); }
    catch { return true; }
    if (next === decoded) break;
    decoded = next;
  }
  if (decoded.includes("\0") || decoded.includes("\\") || decoded.split(/[\\/]/).some((segment) => segment === "..")) return true;
  const candidate = resolve(webRoot, `.${decoded.startsWith("/") ? decoded : `/${decoded}`}`);
  const fromRoot = relative(resolve(webRoot), candidate);
  return fromRoot.startsWith("..") || isAbsolute(fromRoot);
}
