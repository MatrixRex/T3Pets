# T3Pets — Floating Bubbles for T3 Code

Unobtrusive, Facebook Messenger–style floating chat bubbles for [T3 Code](https://github.com/pingdotgg/t3code) on Windows and macOS.

## What it does

- **Floating Bubble Dock:** Always-on-top, draggable stack of circular bubbles—one per T3 Code thread that needs you.
- **Visual Attention Cues:**
  - **Spinning cyan/indigo ring** while an agent is running.
  - **Pulsing sky halo + hop + dot badge** when a new assistant reply arrives.
  - **Pulsing amber halo + `!` badge** when a thread needs an approval or question answer.
- **Hover Preview:** Hovering any bubble shows a compact card with the thread title, project, status, and latest reply snippet.
- **Mini-Chat Popover:** Click a bubble to open a focused chat window beside it where you can read replies, approve/decline permissions, answer agent questions, send your next prompt, or jump straight into full T3 Code (`↗ T3`).
- **Only What Needs Me:** The default filter shows threads that are running, waiting for approval or an answer, unread, or open in the mini-chat, and keeps them for 10 minutes afterwards. **Show All Unsettled** and **Show All Recent Threads** are available from the tray icon.
- **Keep This Pet:** Right-click a pet to keep it in every filter, across restarts and settling. Closing it with `×` also stops keeping it.
- **Auto-Collapse:** Sending a message or answering an approval/question automatically collapses the mini-chat back into its bubble (unless pinned with `📌`).

## Run locally

```sh
git clone https://github.com/MatrixRex/T3Pets.git
cd T3Pets
pnpm install
pnpm start
```

On first launch, T3Pets auto-discovers your running local T3 Code server from `~/.t3/userdata/server-runtime.json` and issues a scoped local session token via `t3 auth session issue`. You can customize the server origin, token, thread filter, or auto-collapse behavior anytime via the `⚙` pill or the Windows system tray icon.

## Create a pet in Settings

Open Settings → **Create a Pet**, describe a character, and choose a connected T3 **Model**. Click **Create Pet & Use It**. T3Pets starts a new **No project** chat in T3 Code with its own Scratch folder, using that model's existing login and T3's default permissions. The model list comes directly from T3's provider catalog; no existing chat or project is required. There are no image-provider API keys to configure in T3Pets.

The chosen model must have an image-generation tool enabled in T3 (for example ChatGPT Images or Gemini). T3Pets cannot add image capabilities to a model that lacks them. The new chat uses Default mode. Use **Open in T3 Code** to follow progress or answer any approval requests. If the model list is empty, connect a provider in T3 Code and use **Refresh Models**.

The agent saves an 18-frame PNG under `.t3pets/generated/` inside the new chat's Scratch folder. Existing project folders are not used. T3Pets follows thread events, imports the finished PNG, removes its background, pixelizes it to 64-pixel frames with a shared palette, and applies it as the default skin. Individual pets with an assigned skin keep that assignment. **Cancel Generation** or closing Settings requests that T3 stop the generation thread. Failed or cancelled requests leave your current skin selected. AI-generated layouts can vary; malformed or blank frames are rejected. Generated skins can also be refined with **Pet Skins → Pixelizer**.

## Install launch shortcuts and start at sign-in

Install Node.js and pnpm, then run:

```sh
git clone https://github.com/MatrixRex/T3Pets.git
cd T3Pets
pnpm install
pnpm run setup
```

Setup builds the app and configures the current user without administrator access:

- **Windows:** creates a Desktop shortcut, a Start Menu → T3Pets folder with a shortcut, and a Windows Startup shortcut.
- **macOS:** creates `~/Applications/T3Pets.app` and a login LaunchAgent at `~/Library/LaunchAgents/local.t3pets.plist`. Open the app from your home Applications folder. Automatic launch begins at the next sign-in.

Shortcuts launch directly without a console window. Setup does not launch the app immediately. Run setup again after moving the project or updating dependencies; the launchers reference this folder and its Electron installation. Keep the project folder and `node_modules` in place.

To create/update the launchers and disable automatic startup:

```sh
pnpm run setup --no-startup
```

Use `pnpm run setup`, including `run`: `pnpm setup` is pnpm's own shell-configuration command.

T3 Code must be running for the pets to connect. Its CLI must be installed at `~/.t3/bin` or available on your PATH. On macOS, setup preserves the terminal's PATH for launches from Finder and at sign-in; rerun setup if your CLI location changes. The macOS launcher requires validation on a Mac; development checks currently run on Windows.
