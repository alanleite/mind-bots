# mind-bots

A mind map to see and direct AI agents. Any node can hold an agent session with live state; files and links hang off nodes as references.

## Quick start

Only Node 16 or newer is needed (macOS Apple Silicon or Linux x64):

```
npx mind-bots
```

Open http://127.0.0.1:4580. With no options it starts with simulated agents so you can look around.

To work with your real agents, say which harness to read and add `--control` to also drive it (send messages, start sessions, answer requests, interrupt):

```
npx mind-bots --provider claude-code --control
npx mind-bots --provider codex --control
MV_OPENCODE_URL=http://127.0.0.1:<port> MV_OPENCODE_PASSWORD=<password> npx mind-bots --provider opencode --control
npx mind-bots --provider opencode,claude-code,codex --control
```

What happens the first time: npm downloads the program for your system (40 to 55 MB), and mind-bots offers to prepare voice dictation: a one-time download of the speech model (574 MB) and the speech engine (1.5 to 10 MB by system) into `~/.local/share/mind-bots/voice`, each checked by sha256, resumable, with no sudo and no other program to install. Answer `n` to skip it: everything else works and the editor says dictation is unavailable. Run `npx mind-bots setup` whenever you want it later (`--yes` skips the question). Nothing leaves your machine: transcription runs locally.

The microphone only works on `http://localhost`/`127.0.0.1` or over HTTPS. If you open the editor from another device by plain `http://<address>`, the browser blocks recording; put it behind HTTPS (for example a reverse proxy) or use an SSH tunnel to `localhost`.

Install once instead of using npx: `npm install -g mind-bots`, then run `mind-bots`.

## Options

```
npx mind-bots --help
npx mind-bots --port 4590 --host 127.0.0.1 --data ~/my-folder
```

The editor is in English. To run it in Portuguese, add `--lang pt` (or set `MV_LANG=pt`); `--lang en` is the default.

`--provider` takes one or more values, comma separated: `sim` (default), `opencode`, `claude-code`, `codex`.

| I want | Command |
|---|---|
| OpenCode, view only | `MV_OPENCODE_URL=http://127.0.0.1:<port> MV_OPENCODE_PASSWORD=<password> npx mind-bots --provider opencode` |
| Claude Code, view only | `MV_CLAUDE_DIR=<projects folder> npx mind-bots --provider claude-code` (`MV_CLAUDE_BIN` points to the `claude` program if it is not on the PATH) |
| Codex, view only | `npx mind-bots --provider codex` (`MV_CODEX_HOME` points to the Codex folder, default `~/.codex`; `MV_CODEX_BIN` to the `codex` program if it is not on the PATH) |
| Several, view only | each one's variables and `--provider opencode,claude-code,codex` |
| Drive the sessions | add `--control` to any of the above |

Without `--control`, opencode, claude-code and codex are read-only: importing and following work; sending messages, starting sessions, answering requests and interrupting do not. `--control` also turns scheduling on (the clock fires the scheduled texts, checking every second). `sim` runs without `--control`, but scheduling only works with it.

Codex talks to Codex's own shared server (the one the terminal `codex` uses) and starts it if it is not running (`codex app-server daemon start`); to stop it, run `codex app-server daemon stop`. Starting sessions and sending messages require a logged-in Codex (`codex login`); listing and importing do not.

Voice dictation runs locally with whisper.cpp (model: Whisper large-v3-turbo, 5-bit quantized). `mind-bots setup` (or the question on the first run) downloads the model and a speech engine into `<data>/voice`, each pinned to one version and checked by sha256: on macOS Apple Silicon the engine is the `@fugood/node-whisper` Node addon (Metal GPU, loaded inside mind-bots); on Linux x64 it is the official `whisper-cli` build from the whisper.cpp releases. On Linux the engine needs the `libgomp1` package (the OpenMP runtime), which most distributions already have. The editor's browser converts the recording to 16 kHz audio itself, so no `ffmpeg` is needed. `MV_WHISPER_MODEL` points to your own ggml model, `MV_WHISPER_BIN` to your own `whisper-cli`, `MV_WHISPER_ADDON` to your own whisper.cpp Node addon, and `MV_WHISPER_LANGUAGE` sets the language (default `auto`). Without the files the editor says why dictation is unavailable and everything else works.

## Build the binary

Needs only bun.

```
cd mind-bots && bun build.ts
```

Output: `mind-bots/dist/mind-bots`. Other system: `bun build.ts bun-linux-x64`.

## npm packages

`bun mind-bots/npm/pack.ts <folder with mind-bots-macos-arm64 and mind-bots-linux-x64>` assembles `mind-bots` (a small Node launcher) and one `@alanleite/mind-bots-<system>` package per system (`darwin-arm64`, `linux-x64`), and runs `npm pack` on each; it does not publish.

## Releasing

The version lives in one place: `const version` in `mind-bots/main.ts`; the packages and `--version` read it. To release:

1. Change `version` in `mind-bots/main.ts` and commit it.
2. Tag it and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z` (the tag must equal `v` plus the version, or the workflow stops).
3. `.github/workflows/publish.yml` runs the tests and `tsc`, builds the macOS arm64 and Linux x64 binaries (both cross-compiled on Linux), packs and publishes `@alanleite/mind-bots-darwin-arm64`, `@alanleite/mind-bots-linux-x64` and then `mind-bots`, with provenance and no stored token.
4. If npm stages the packages instead of publishing them, approve them on npmjs.com (user menu, Staged Packages) or with `npm stage approve`; the workflow prints a reminder.

One-time setup, for each of the three packages on npmjs.com (package Settings, Trusted Publisher, GitHub Actions): owner (the account that owns github.com/alanleite/mind-bots), repository `mind-bots`, workflow filename `publish.yml`, environment empty. If npmjs.com does not let you configure a Trusted Publisher for a package that does not exist yet, publish the first version of each package by hand with `npm publish --access public` from the packed `.tgz` files, then add the Trusted Publisher.

## License

MIT, see `LICENSE`.
