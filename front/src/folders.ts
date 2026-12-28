import { t } from "./i18n"

export type Place = { folder: string; group: { key: string; title: string } }

export type FolderResult = { ok: true; provider: string; place: Place } | { ok: false; error: string; code?: string }

export type TypedPath = { ok: true; path: string } | { ok: false; error: string }

export const homeFrom = (paths: (string | undefined)[]): string | undefined => {
  for (const path of paths) {
    const found = path ? /^(\/Users\/[^/]+|\/home\/[^/]+)(\/|$)/.exec(path) : null
    if (found) return found[1]
  }
  return undefined
}

const unquote = (text: string): string => {
  const quoted = /^(['"])(.*)\1$/s.exec(text)
  if (quoted) return quoted[2]!
  return text.replace(/\\(.)/g, "$1")
}

export const typedPath = (text: string, home: string | undefined): TypedPath => {
  let path = unquote(text.trim()).trim()
  if (path.startsWith("file://")) {
    try {
      path = decodeURIComponent(path.slice("file://".length))
    } catch {
      return { ok: false, error: t("folders.unreadableFileUrl") }
    }
  }
  if (path === "") return { ok: false, error: t("folders.enterAbsolutePath") }
  if (path === "~" || path.startsWith("~/")) {
    if (!home) return { ok: false, error: t("folders.homeUnknown") }
    path = home + path.slice(1)
  }
  if (!path.startsWith("/")) return { ok: false, error: t("folders.pathMustBeAbsolute") }
  const clean = path.replace(/\/{2,}/g, "/")
  return { ok: true, path: clean.length > 1 ? clean.replace(/\/+$/, "") : clean }
}
