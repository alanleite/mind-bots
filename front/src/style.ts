const palette = `
:root {
  --mv-surface: #fff;
  --mv-soft: #f4f3ef;
  --mv-hover: #e6e4dc;
  --mv-line: #dcd9d0;
  --mv-ink: #2b2b2b;
  --mv-muted: #8f8c84;
  --mv-danger: #a61b1b;
  --mv-danger-soft: #fde8e8;
  --mv-alarm: #c62828;
  --mv-overlay: rgba(20, 20, 18, .95);
  --mv-on-overlay: #f3f3f1;
  --mv-overlay-ink: #2b2b2b;
  --mv-code-bg: color-mix(in srgb, var(--mv-ink) 8%, transparent);
  --mv-link: #1d5fbf;
  --mv-faint: #9a978e;
  --mv-code-ink: #9a4f00;
  --mv-tk-keyword: #7c3aad;
  --mv-tk-string: #2f7d32;
  --mv-tk-number: #b35900;
  --mv-tk-command: #1d5fbf;
}
:root[data-theme="dark"] {
  --mv-surface: #141414;
  --mv-soft: #1f1f1f;
  --mv-hover: #2a2a2a;
  --mv-line: #3d3d3d;
  --mv-ink: #ededeb;
  --mv-muted: #a8a6a0;
  --mv-danger: #ffa8a8;
  --mv-danger-soft: #2c1111;
  --mv-alarm: #ff6b6b;
  --mv-overlay: rgba(0, 0, 0, .95);
  --mv-on-overlay: #ededeb;
  --mv-overlay-ink: #141414;
  --mv-link: #74c0fc;
  --mv-faint: #6e6c68;
  --mv-code-ink: #e3c27e;
  --mv-tk-keyword: #c8a2f0;
  --mv-tk-string: #b5d98a;
  --mv-tk-number: #f2a07b;
  --mv-tk-command: #8db7ff;
}
`

const injected = new Set<string>()

export const injectStyle = (id: string, text: string) => {
  if (injected.size === 0) {
    injected.add("palette")
    const base = document.createElement("style")
    base.textContent = palette
    document.head.prepend(base)
  }
  if (injected.has(id)) return
  injected.add(id)
  const style = document.createElement("style")
  style.textContent = text
  document.head.append(style)
}
