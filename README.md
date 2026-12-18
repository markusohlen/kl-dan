# Klådan

A Windows terminal built for Claude Code. It uses only Electron plus a small C# console host that is compiled with the C# compiler built into Windows; there are no other packages.

## Install

Download `KladanSetup.exe` from the [latest release](https://github.com/markusohlen/kl-dan/releases/latest) and run it. Windows SmartScreen may warn because the exe isn't signed: choose **More info → Run anyway**.

It installs for the current user, with no admin rights, into `%LOCALAPPDATA%\Programs\Klådan`, and adds **Klådan** to the Start Menu and to Windows' installed apps (uninstall from there).

Klådan needs [Git for Windows](https://git-scm.com) and [Claude Code](https://claude.com/claude-code). The setup's first question lists whichever of them are missing, and installs them too, for the current user only and without an admin prompt:

- **Git for Windows**: the latest release's own installer, run silently into `%LOCALAPPDATA%\Programs\Git` after checking it against the SHA-256 GitHub publishes. It is never run when a Git for Windows install is already registered, because its installer would move that install.
- **Claude Code**: Anthropic's official installer (`irm https://claude.ai/install.ps1 | iex`), which checks its own download. Sign in the first time you open a Claude tab.

To build the setup yourself, run `npm run build`; it lands in `dist\`.

## Updates

Installed copies run the release GitHub marks as **Latest**. Pushing to `main` reaches nobody until it is released; drafts and pre-releases are never installed.

- Every start asks GitHub for the latest release and, if it differs from the installed one, switches to it before the window opens.
- While it runs, it checks once each morning. If a new release is out, an **Update ready · Restart** button appears in the tab bar. Restarting applies the update, and tabs and Claude conversations come back.
- When `runtime.json` names a new Electron version, the official build is downloaded and checked against its SHA-256 on the next start.
- When `launcher/Launcher.cs` changes, the installed launcher rebuilds itself.

Marking an older release as Latest on GitHub moves everyone back to it, which is how to roll back a bad release.

## Releasing

1. Bump `version` in `package.json` and `AssemblyVersion` in `launcher/Launcher.cs`, and commit to `main`.
2. Build the setup and publish the release with it attached:

```powershell
npm run build
gh release create vX.Y.Z dist/KladanSetup.exe --target main --title "Klådan X.Y.Z" --generate-notes
```

After upgrading Electron (`npm install electron@x.y.z`), `npm run build` also refreshes `runtime.json`; commit it before releasing.

## Development

Run `npm start` in this folder. `npm run shortcut` makes a **Klådan (dev)** Start Menu entry. The development copy uses its own app ID, so it never takes over the installed app's Start Menu entry or notifications.

## What it does differently

- **Rendering that holds up.** Claude runs in its flicker-free full-screen renderer (`CLAUDE_CODE_NO_FLICKER=1`), and the terminal implements everything that renderer uses: alternate screen, SGR mouse, synchronized output, bracketed paste, truecolor. Box-drawing and block characters are drawn as shapes, so borders and the logo line up at any font size. If a screen ever looks wrong, **Ctrl+Shift+L** repaints it, which replaces "resize the window to fix it". It also saves the pane's recent output and screen to `%TEMP%\kladan\captures` (the last five are kept), so the garbling can be replayed and fixed: `node test/replay-capture.js <file>`.
- **Knows what Claude is doing.** Claude panes start with hooks that report back to the terminal. The tab dot turns blue while Claude works, amber when it needs you (permission prompt), and green when it has finished. When the window or tab isn't in view you get a Windows notification; clicking it takes you to that pane.
- **Shows your plan usage.** The bar in the top right corner shows how much of Claude's 5-hour session limit is used and how long until it resets. A weekly limit joins it from 80%. Hover for every limit, its reset time, how much of its period has passed (the white line) and what used the most in the last 24 hours; click to check again. It comes from Claude Code's own `/usage`, which costs no tokens, and stays hidden when you don't use a Claude subscription.
- **Tabs survive restarts.** Tabs, splits and folders are restored, and each Claude pane resumes its conversation.
- **Projects first.** **Ctrl+Shift+T** opens a picker listing your parent folders (such as `C:\Dev`) and the projects inside them: Enter starts Claude, Shift+Enter continues the last conversation, Ctrl+Enter opens a shell.
- **Tools.** **Ctrl+Shift+P** runs scripts for jobs that don't need Claude, such as resetting the Tenstar demo data, restarting Tenstar services or switching TUX between API ports. See [Tools](#tools).
- **Links.** Ctrl+click a file path (`src/app.ts:42`, `C:\x\File.cs(12,5)`) to open it in VS Code at that line, or a URL to open it in the browser.
- **Paste and drop.** Ctrl+V pastes text; an image on the clipboard is saved as a PNG and pasted as a path, which Claude attaches as an image. Dropped files are pasted as paths.

## Keys

| Keys | Action |
| --- | --- |
| Ctrl+Shift+T | Open a project in a new tab |
| Ctrl+Shift+E / Ctrl+Shift+D | Split with a Claude / shell pane in the same folder |
| Ctrl+Shift+P | Run or create a tool |
| Ctrl+Shift+W | Close pane |
| Ctrl+Tab, Ctrl+1…9 | Switch tabs |
| Ctrl+Alt+← / → | Move between panes |
| Ctrl+C / Ctrl+V | Copy selection (otherwise interrupt) / paste |
| Win+V | Paste from the Windows clipboard history |
| Shift+arrows, Shift+Home / End | Select text you are typing; add Ctrl for whole words, or to the start / end |
| Ctrl+A | Select everything you have typed; with an empty Claude prompt, the whole screen |
| Ctrl+X | Cut the selected text in Claude's prompt |
| Shift+drag | Select text while Claude has the mouse |
| Ctrl+Shift+F | Find |
| Ctrl+Shift+L | Repaint (and save a capture of the pane for diagnosis) |
| Ctrl+Shift+R | Restart pane (Claude resumes its conversation) |
| Ctrl+= / Ctrl+- / Ctrl+0 | Font size |
| Shift+Enter | New line in Claude's prompt |
| F1 | All shortcuts |

## Tools

A tool is a folder with a `tool.json` and a script. Picking it shows a form with its options, and the script then runs in a terminal pane.

To make one, press **Ctrl+Shift+P**, type a name and choose **Create**. That adds a working tool to your own tools folder and opens Claude there to write it. `tool.json` looks like this:

```json
{
  "name": "Clean build output",
  "description": "Deletes bin and obj folders",
  "run": "run.ps1",
  "warning": "Deleted folders can't be restored.",
  "options": [
    { "name": "Packages", "type": "checkbox", "label": "Also delete node_modules", "default": false },
    { "name": "Folder", "type": "text", "label": "Folder", "description": "Empty means the current folder" },
    { "name": "Configuration", "type": "choice", "label": "Configuration", "choices": ["Debug", "Release"] }
  ]
}
```

- **`run`** is a `.ps1`, `.js`, `.cmd`, `.bat` or `.exe` file. `.ps1` files run in Windows PowerShell 5.1, so save them as UTF-8 with BOM if they contain non-ASCII characters. `.js` files need Node.js on PATH.
- **`options`** are the fields in the form. Each reaches a `.ps1` script as a parameter, here `param([switch]$Packages, [string]$Folder, [string]$Configuration)`, and a `.js` or `.exe` file as `--Packages` or `--Folder=value`. Unchecked boxes and empty texts are left out. A `choice` lists all its values; ↑ and ↓ pick one, and Tab goes to the next field. `.cmd` and `.bat` files can't have options.
- **`warning`** is shown in the form. Use it when the tool deletes or changes something. A tool with neither options nor a warning runs as soon as you pick it.
- **It starts in the folder of the pane you ran it from.** Use `$PSScriptRoot` for files next to the script.
- **A non-zero exit code means it failed.** If you are looking elsewhere when it ends, you get a notification.
- **Nothing runs by itself.** Tool panes are not restored after a restart, and running one again shows the form again.
- **Edits apply the next time you run it**, with no restart. A tool with a mistake in `tool.json` is listed with the error.

| Folder | Who gets it |
| --- | --- |
| `%APPDATA%\Klådan\tools` | Only you. Updates never touch it. |
| `tools\` in this repository | Everyone, with the next update. To share a tool, move its folder here and push to `main`. |

## Settings

Your personal configuration lives in `%APPDATA%\Klådan\settings.json`; Ctrl+, opens it.

- **Only you change it.** Updates from this repository never overwrite it. The one exception is `projectRoots`, which the project picker's **Add parent folder…** and ✕ buttons edit.
- **Restart to apply.** Edits made in the file take effect after a restart; picker changes apply right away.
- **New settings use their defaults.** If a later version adds a setting, it uses its default without being written into your file.

### Folders and programs

| Setting | Default | What it does |
| --- | --- | --- |
| `projectRoots` | Common code folders that exist (`C:\Dev`, `C:\Source`, `C:\Src`, `C:\Repos`, `C:\Projects`, `C:\Code`, `C:\Git`, the same names on `D:`, and `source\repos`, `repos`, `Projects`, `Documents\GitHub`, `dev`, `code` in your user folder), otherwise your home folder | The parent folders in the project picker (Ctrl+Shift+T); their subfolders are listed as projects. Manage them in the picker with **Add parent folder…** and ✕; no restart needed. |
| `shell` | `""`: PowerShell 7 if installed, otherwise Windows PowerShell | The full command line for shell panes, for example `"cmd.exe"`, or `"\"C:\\Program Files\\Git\\bin\\bash.exe\" --login -i"` for Git Bash. |
| `claudeCommand` | `""`: `claude` on PATH, then `%USERPROFILE%\.local\bin\claude.exe` | Which Claude Code program to run. Set it only if Claude lives somewhere unusual or you want a specific build, e.g. `"C:\\Tools\\claude.exe"`. A `.cmd` (npm install) also works. |
| `claudeArgs` | `[]` | Extra command-line options added every time the terminal starts Claude in a Claude pane. For example, `["--model", "claude-opus-5-5"]` always picks that model, and `["--add-dir", "C:\\Dev\\Shared"]` gives every session access to an extra folder. They come after the terminal's own options (`--settings` for the status hooks, plus `--resume` or `--continue` when continuing a conversation). They don't apply to `claude` typed by hand in a shell pane. |
| `claudeFullscreen` | `true` | `true` makes Claude use its flicker-free full-screen renderer (`CLAUDE_CODE_NO_FLICKER=1`), which keeps its UI from disappearing or garbling. `false` leaves it to Claude's own `/tui` setting. |

### Looks and behaviour

| Setting | Default | What it does |
| --- | --- | --- |
| `fontFamily`, `fontSize`, `lineHeight` | Cascadia Mono, `14`, `1.2` | The terminal font. Ctrl+= / Ctrl+- zoom is remembered separately; `fontSize` is the starting size and what Ctrl+0 resets to. |
| `scrollback` | `10000` | How many lines a pane keeps for scrolling back. Claude's full-screen mode keeps its own history, so this mostly affects shell panes. |
| `notifications` | `true` | Windows notifications when Claude needs you or finishes while you're looking elsewhere. Turning it off keeps the coloured tab dots. |
| `usageBar` | `true` | The plan usage bar. It is checked at start, when Claude finishes and when you hover over it, and regularly while you use the window or Claude works. `false` removes it and stops the checks. |
| `usageCheckMinutes` | `5` | Minutes between the regular checks, at least `1`. A check uses no tokens and doesn't touch your conversations; it runs Claude Code in the background for a second or two. |
| `copyOnSelect` | `false` | `true` copies text as soon as you select it, without needing Ctrl+C. |
| `confirmQuit` | `true` | Asks before closing the window while Claude is working in a pane. |
| `theme` | `{}` | Colour overrides: `background`, `foreground`, `cursor` (also the accent colour), `cursorText`, `selection`, `link`, `searchMatch`, `searchCurrent`, and `palette` (a list of 16 colours). For example, `{ "background": "#101418", "cursor": "#4ea1ff" }`. |

## How it works

- `host/ConptyHost.cs` → `bin/ctermhost.exe` (rebuilt automatically when the source changes). It runs each pane inside a Windows pseudo console (ConPTY) and relays it over stdio. In `hook` mode it forwards Claude Code hook events to the app over a local, token-protected HTTP port.
- `src/main.js`: the Electron main process (panes, hook server, notifications, state).
- `src/tools.js`: finds, starts and creates tools.
- `src/usage.js`: reads plan usage from `claude -p /usage`.
- `src/renderer/vt.js`: the terminal emulator (VT parser and screen model).
- `src/renderer/prompt.js`: keyboard selection in Claude's prompt, which has none of its own. Shells select text themselves; the terminal only passes them the keys.
- `src/renderer/view.js`: canvas rendering, input, selection, links and search; `app.js` holds tabs, splits and the project picker.

The hooks are passed with `claude --settings`, so your own Claude settings and hooks are not changed.

## Tests

```bash
npm test
```

`test/vt.test.js` covers the emulator, including a replay of a real Claude Code session; `test/prompt.test.js` covers selecting in Claude's prompt; `test/host.test.js` covers the ConPTY host; `test/tools.test.js` covers tools; `test/usage.test.js` covers reading plan usage. For UI testing, start the app with `CLAUDE_TERM_DEBUG=1` and drive it with `test/drive.js`.
