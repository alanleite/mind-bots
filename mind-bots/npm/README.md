# mind-bots

A mind map to see and direct AI agents (OpenCode, Claude Code and Codex). Any node can hold an agent session with live state; files and links hang off nodes as references.

```
npx mind-bots
```

Open http://127.0.0.1:4580. With no options it starts with simulated agents. It needs Node 20 or newer and nothing else: one package of plain JavaScript, no executable download and no native module (the map database is SQLite compiled to WebAssembly).

With your agents (add `--control` to drive them, not just watch):

```
npx mind-bots --provider claude-code --control
npx mind-bots --provider codex --control
MV_OPENCODE_URL=http://127.0.0.1:<port> MV_OPENCODE_PASSWORD=<password> npx mind-bots --provider opencode --control
```

`npx mind-bots --help` lists every option.

## First run

mind-bots offers to prepare voice dictation: a one-time download of the speech model (574 MB) and the speech engine (1.5 to 10 MB by system) into `~/.local/share/mind-bots/voice`, each checked by sha256 and resumable. No sudo, no ffmpeg, nothing else to install. Answer `n` to skip it: everything else works, and the editor says why dictation is unavailable. `npx mind-bots setup` does it later (`--yes` skips the question). Transcription runs locally. Dictation is the only part that loads native code: the speech engine downloaded by this step (macOS Apple Silicon and Linux x64). If it cannot be loaded, dictation is unavailable and everything else keeps working.

The microphone only works on `localhost`/`127.0.0.1` or over HTTPS (for example behind a reverse proxy). From another device by plain `http://<address>` the browser blocks recording.

The first voice check after a download compiles GPU kernels once on macOS and can take about 20 seconds or more; `mind-bots setup` shows that it is still working.

## Your map

The map is stored in `map.db` inside the data folder (`--data`, default `~/.local/share/mind-bots`). It is a regular SQLite file. A database that an earlier version left in write-ahead-log mode is folded into the main file and switched to the rollback journal the first time it is opened, so stop the earlier version before opening the same file with this one.

Install once: `npm install -g mind-bots`, then `mind-bots`.

Source and docs: https://github.com/alanleite/mind-bots. MIT license.
