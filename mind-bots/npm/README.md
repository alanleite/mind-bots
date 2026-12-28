# mind-bots

A mind map to see and direct AI agents (OpenCode, Claude Code and Codex). Any node can hold an agent session with live state; files and links hang off nodes as references.

```
npx mind-bots
```

Open http://127.0.0.1:4580. With no options it starts with simulated agents. Only Node 16 or newer is needed; macOS Apple Silicon and Linux x64 are supported.

With your agents (add `--control` to drive them, not just watch):

```
npx mind-bots --provider claude-code --control
npx mind-bots --provider codex --control
MV_OPENCODE_URL=http://127.0.0.1:<port> MV_OPENCODE_PASSWORD=<password> npx mind-bots --provider opencode --control
```

`npx mind-bots --help` lists every option.

## First run

npm downloads the program for your system (40 to 55 MB, installed as an optional dependency: do not use `--omit=optional`). Then mind-bots offers to prepare voice dictation: a one-time download of the speech model (574 MB) and the speech engine (1.5 to 10 MB by system) into `~/.local/share/mind-bots/voice`, each checked by sha256 and resumable. No sudo, no ffmpeg, nothing else to install. Answer `n` to skip it: everything else works, and the editor says why dictation is unavailable. `npx mind-bots setup` does it later (`--yes` skips the question). Transcription runs locally.

The microphone only works on `localhost`/`127.0.0.1` or over HTTPS (for example behind a reverse proxy). From another device by plain `http://<address>` the browser blocks recording.

If npm skipped the binary package (for example `--omit=optional`, or an npx cache made while it was not yet available), the launcher fetches the exact same version once from the npm registry, checks its sha512 integrity and keeps it in the user cache folder (`~/Library/Caches/mind-bots` on macOS, `~/.cache/mind-bots` on Linux).

The first voice check after a download compiles GPU kernels once on macOS and can take about 20 seconds or more; `mind-bots setup` shows that it is still working.

Install once: `npm install -g mind-bots`, then `mind-bots`.

Source and docs: https://github.com/alanleite/mind-bots. MIT license.
