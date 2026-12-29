# mind-bots

MindNode-style web tool for the user to see and direct AI agents. It is a mind map of nodes, with .md files and links as references; any node can receive an agent (orchestrator, lead or subagent) with live state.

## Architecture

harness (OpenCode, others in the future) -> provider (translates the harness into canonical agent events) -> core (owner of the map; database later) -> map + map change events -> visual interfaces.

The interface never changes the map: it sends actions to the core, which decides and returns events. Hexagonal architecture; side effects only in the adapters.

## Harness-agnostic core

- The core and the server know no harness: no OpenCode or project as a concept. A node's folder is opaque text to them; what it is and which harness group it belongs to is the provider's business. Whatever belongs to a harness stays in its provider.
- Only one kind of node: every node is a plain node, and there is no node that differs by type (`kind` left the contract). What used to set a node apart became an optional extension of any node: color (`color`, paints the node and the lines below), agent (`agent`, the session), schedule (`schedule`, only on a node with an agent), folder (`folder`), follow (`followed`) and archived (`archived`).
- Node folder (`folder`): our own metadata, stored on the node itself. A new node copies its parent's folder at creation time (child and sibling); after that it does not follow the parent: moving does not change the folder, and it only changes when the user edits it by hand (`changeFolder`). A session started on a node runs in the node's folder. On a node with an agent, the folder that counts is the session's (a harness fact): editing it is a request to the harness, and the node only shows the new folder once the harness confirms; a provider without the capability refuses with a clear message.
- Follow (`followed`) is an extension of any node with a folder: new sessions of that folder in the harness enter on their own under that node. Only one node follows each folder; following on another node moves the follow to it.
- The map starts empty. Sessions and folders enter by the user's choice (catalog, `importSession`, `importGroup`); after that, whatever belongs to what is already on the map (a new session of a followed folder, a subagent of a followed session, a session created by a followed session) enters on its own. Importing only helps with arranging: importing a folder creates (or reuses) a plain node with the folder and following; importing a loose session with no node for its folder creates a plain node with the folder only as a place, without following. Nothing depends on any particular client. `untrack` removes from the map without touching the harness; deleting never commands the harness.
- Ownership: every session on the map (started by the map, imported or placed there by the user, including dragged under another) is the root of an ownership. Everything born from it in the harness is ours and is monitored automatically, at any depth: subagents (parent session) and sessions it creates by itself (`agent.harness.createdBy`), and what those create. Monitored means having a node on the map, live state, reconciliation and events like any followed session; hiding or collapsing is only editor display. A session created by itself enters under its creator's node (first arrangement; the relation is not fixed, the place the user gave prevails), with the harness's `interaction.human`, and never creates a folder node. Only exception: a session the user took off the map (`untrack`) does not come back on its own, nor does what it creates afterwards; the memory is kept in the creator node's `dismissedSessions`. How to find out who created a session is the provider's business; a provider that does not know does not report it, and nothing changes.
- Archive is our own metadata (`archived`, `archiveNode`/`restoreNode`): it hides any node (except the root) on the map and nothing else; the archived session and everything under it keep existing, followed and kept up to date (what is born from them enters under and stays hidden along), and no import, reimport or reconciliation puts it there or takes it out (see `docs/language.md`).
- Three kinds of data, each with an owner: harness facts (`agent.harness`: group, session folder, parent session, fixed relation, last activity; title of the node created by the import; state; references recognized in the session, `origin: harness`), which the harness sends and reimport and reconciliation fix on their own, and which the map only changes by asking the harness (the session's folder, the title of the node created for a session), showing the change once the harness confirms; our own metadata (node folder, follow, color, hand-placed references, `origin: user`, and the memory of dismissed ones; icon, titles of user nodes, plain nodes), which the harness never changes; position (parent and order on the map), which belongs to the user, with the fixed subagent rule below.
- What the provider says about where to put a session (folder, group, parent session) is an optional hint for the first arrangement, wanted when the harness knows: it puts the session under the node that follows its folder (or the node with the folder), and the subagent under the session that created it.
- The map structure is ours: any node can go under any other that is not its descendant, and the place the user gave a node prevails; no import, reconciliation or harness change undoes it, except by the fixed subagent rule. There is no group boundary: no refusal for belonging to a harness group, no automatic repositioning by group or folder, and moving a node never asks the harness for anything.
- Session role: a session imported from the harness has no role (`agent.role` absent), except `subagent`, which is a harness fact. `orchestrator` and `lead` are our own metadata, only when the user picks them when starting a session through the map; reimport and reconciliation never change them.
- Fixed subagent: the subagent belongs to the session that created it when the provider declares that relation as fixed (`owner`). It cannot be moved, not even reordered inside the owner session's node, its link does not pass to another node and, when the owner session moves to another node, it goes along.
- The consistency check runs at startup, on reconnect, after importing and on demand: it fixes the harness facts and reports the rest in the log and to the interfaces.
- A harness with no notion of group or parent session works the same: its sessions enter under a node named after the provider.
- A capability a harness does not offer is the absence of the method in the provider; the action that depends on it is refused with a clear message.

## Code rules

- TypeScript, bun (`bun test`), only pure functions and types, no classes. Runtime code (everything the published package runs) uses only Node APIs, `ws` and `node-sqlite3-wasm`, never Bun APIs: bun is the test runner and the build tool; `front/server.ts` and `server/client.ts` are Bun-only development tools and are not shipped.
- No comments in the code (nor in tests).
- Do not add unrequested functionality; reuse what exists; fewer parts.
- Everything is in English: code, names, messages, tests, docs and commit messages.
- Nothing public except the repository alanleite/mind-bots and the project's npm package: no other publishing on the internet, issues or external PRs.

## Folders

- `core/`: map language and pure functions (owner of the contract, see `docs/language.md`).
- `front/`: mind map editor.
- `provider/`: harness connection.
- `server/`: core server (WebSocket, stores, files).
- `mind-bots/`: the npm package: one Node >= 20 JavaScript bundle (server and editor) and its build script (`bun build.ts`).
- `docs/`: shared documentation.

The repository root belongs to the core/ front.
