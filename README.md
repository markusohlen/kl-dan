# Claude Terminal

A Windows terminal built for Claude Code. It uses only Electron plus a small C# console host that is compiled with the C# compiler built into Windows; there are no other packages.

## Install

Run `ClaudeTerminalSetup.exe` (build it with `npm run build`; it lands in `dist\`). It installs for the current user, with no admin rights, into `%LOCALAPPDATA%\Programs\Claude Terminal`, and adds **Claude Terminal** to the Start Menu and to Windows' installed apps (uninstall from there).

It needs Git for Windows, read access to this repository in Azure DevOps (your normal git login is used), and Claude Code.

## Updates

The installed copy is a clone of `main` in this repository.

- Every start fetches `main` and applies new commits before the window opens.
- While it runs, it checks once each morning. If something new has landed, an **Update ready · Restart** button appears in the tab bar. Restarting applies the update, and tabs and Claude conversations come back.
- When `runtime.json` names a new Electron version, the official build is downloaded and checked against its SHA-256 on the next start.
- When `launcher/Launcher.cs` changes, the installed launcher rebuilds itself.

To ship a change: push to `main`. After upgrading Electron (`npm install electron@x.y.z`), run `npm run build` to refresh `runtime.json` and commit it.

## Development

Run `npm start` in this folder. `npm run shortcut` makes a **Claude Terminal (dev)** Start Menu entry. The development copy uses its own app ID, so it never takes over the installed app's Start Menu entry or notifications.

## What it does differently

- **Rendering that holds up.** Claude runs in its flicker-free full-screen renderer (`CLAUDE_CODE_NO_FLICKER=1`), and the terminal implements everything that renderer uses: alternate screen, SGR mouse, synchronized output, bracketed paste, truecolor. Box-drawing and block characters are drawn as shapes, so borders and the logo line up at any font size. If a screen ever looks wrong, **Ctrl+Shift+L** repaints it, which replaces "resize the window to fix it".
- **Knows what Claude is doing.** Claude panes start with hooks that report back to the terminal. The tab dot turns blue while Claude works, amber when it needs you (permission prompt), and green when it has finished. When the window or tab isn't in view you get a Windows notification; clicking it takes you to that pane.
- **Tabs survive restarts.** Tabs, splits and folders are restored, and each Claude pane resumes its conversation.
- **Projects first.** **Ctrl+Shift+T** opens a picker listing your parent folders (such as `C:\Dev`) and the projects inside them: Enter starts Claude, Shift+Enter continues the last conversation, Ctrl+Enter opens a shell.
- **Links.** Ctrl+click a file path (`src/app.ts:42`, `C:\x\File.cs(12,5)`) to open it in VS Code at that line, or a URL to open it in the browser.
- **Paste and drop.** Ctrl+V pastes text; an image on the clipboard is saved as a PNG and pasted as a path, which Claude attaches as an image. Dropped files are pasted as paths.

## Keys

| Keys | Action |
| --- | --- |
| Ctrl+Shift+T | Open a project in a new tab |
| Ctrl+Shift+E / Ctrl+Shift+D | Split with a Claude / shell pane in the same folder |
| Ctrl+Shift+W | Close pane |
| Ctrl+Tab, Ctrl+1…9 | Switch tabs |
| Ctrl+Alt+← / → | Move between panes |
| Ctrl+C / Ctrl+V | Copy selection (otherwise interrupt) / paste |
| Shift+drag | Select text while Claude has the mouse |
| Ctrl+Shift+F | Find |
| Ctrl+Shift+L | Repaint |
| Ctrl+Shift+R | Restart pane (Claude resumes its conversation) |
| Ctrl+= / Ctrl+- / Ctrl+0 | Font size |
| Shift+Enter | New line in Claude's prompt |
| F1 | All shortcuts |

## Settings

`%APPDATA%\Claude Terminal\settings.json` (Ctrl+, opens it; restart to apply):

| Setting | Default | |
| --- | --- | --- |
| `projectRoots` | Common code folders that exist (`C:\Dev`, `C:\Source`, `C:\Repos`, `%USERPROFILE%\source\repos`, `Documents\GitHub`, …), otherwise your home folder | Parent folders whose subfolders the project picker lists. Manage them in the picker with **Add parent folder…** and ✕; no restart needed |
| `claudeFullscreen` | `true` | Force Claude's full-screen renderer; `false` leaves it to Claude's own `/tui` setting |
| `shell` | PowerShell 7 if installed, else Windows PowerShell | Full command line for shell panes |
| `claudeCommand`, `claudeArgs` | `claude` on PATH, `[]` | How Claude is started |
| `fontFamily`, `fontSize`, `lineHeight` | Cascadia Mono, 14, 1.2 | |
| `notifications`, `copyOnSelect`, `confirmQuit` | `true`, `false`, `true` | |
| `theme` | | Override `background`, `foreground`, `cursor`, `selection`, `palette` (16 colours) |

## How it works

- `host/ConptyHost.cs` → `bin/ctermhost.exe` (rebuilt automatically when the source changes). It runs each pane inside a Windows pseudo console (ConPTY) and relays it over stdio. In `hook` mode it forwards Claude Code hook events to the app over a local, token-protected HTTP port.
- `src/main.js`: the Electron main process (panes, hook server, notifications, state).
- `src/renderer/vt.js`: the terminal emulator (VT parser and screen model).
- `src/renderer/view.js`: canvas rendering, input, selection, links and search; `app.js` holds tabs, splits and the project picker.

The hooks are passed with `claude --settings`, so your own Claude settings and hooks are not changed.

## Tests

```bash
npm test
```

`test/vt.test.js` covers the emulator, including a replay of a real Claude Code session; `test/host.test.js` covers the ConPTY host. For UI testing, start the app with `CLAUDE_TERM_DEBUG=1` and drive it with `test/drive.js`.
