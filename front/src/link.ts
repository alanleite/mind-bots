const unquote = (line: string): string => {
  const quoted = /^(["'])(.*)\1$/.exec(line)
  return quoted ? quoted[2].trim() : line
}

const plain = (line: string): string => {
  if (!/^file:\/\//i.test(line)) return line.replace(/\\(.)/g, "$1")
  try {
    return decodeURIComponent(line.replace(/^file:\/\/(localhost)?/i, ""))
  } catch {
    return ""
  }
}

export const targetOf = (raw: string): string | null => {
  const line = plain(unquote(raw.trim()))
  if (/^https?:\/\/\S+$/i.test(line)) return line
  if (!/^(\/|~\/)/.test(line)) return null
  const target = line.replace(/\/+$/, "")
  return target.split("/").some(Boolean) ? target : null
}

export const pastedTargets = (text: string): string[] => {
  const targets: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue
    const target = targetOf(raw)
    if (!target) return []
    if (!targets.includes(target)) targets.push(target)
  }
  return targets
}

const urls = /https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'»]/gi

export const urlOf = (title: string): string | null => title.match(urls)?.[0] ?? null

export const urlLimit = 48

export const shortUrl = (url: string, limit = urlLimit): string => {
  if (url.length <= limit) return url
  const bare = url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/+$/, "")
  if (bare.length <= limit) return bare
  const [host, ...path] = bare.split(/[/?#]/)
  const last = path.filter(Boolean).pop()
  const short = last ? `${host}/…/${last}` : host
  return short.length <= limit ? short : `${short.slice(0, limit - 1)}…`
}

export const shownTitle = (title: string): string => title.replace(urls, (url) => shortUrl(url))
