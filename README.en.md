# DSH Xixi Bot

[简体中文](README.md) · [Releases](https://github.com/UltimateJob/dsh-xixi-bot/releases)

A personal assistant for DeepSeek Harness. Xixi can create registered project directories, work directly with native tools, coordinate subagents and follow up on existing sessions. Keep notes, review activity, confirm requests and schedule one-off or recurring reminders in the sidebar.

## Installation

Use Node.js 22.19 or newer, pnpm and the DSH CLI. Tested on macOS with DSH Web 0.3.0-rc.3 and a mock model.

```sh
git clone https://github.com/UltimateJob/dsh-xixi-bot.git
cd dsh-xixi-bot
pnpm install --frozen-lockfile
dsh plugin --profile web add "link:$PWD"
```

Replace `web` with `desktop` for the desktop profile. Restart DSH and open **DSH Xixi Bot**. Do not enable the legacy personal bot in the same profile. Both use the same storage domain, session identity and local endpoints.

## Optional SSH computer

Use a dedicated, unprivileged Linux account with Python 3. Install Chrome or Chromium and the desktop dependencies listed in the [setup guide](README.md#云电脑). On a new Ubuntu server, an administrator can review and run `scripts/setup-cloud.sh` with one Ed25519 **public** key to install those dependencies and create the dsh-xixi account. Install the browser separately.

Verify the server fingerprint using OpenSSH on the DSH host first. Open **Workspace → Settings → Cloud computer**. Automatic pairing generates or reuses the local key at `~/.ssh/dsh-xixi-bot_ed25519`, adds its public key to the remote account if needed, then checks key-only access. macOS prompts locally for the initial password. You can also use an existing key. Keep the unencrypted local key private. Removing a connection does not revoke the key or erase browser data.

The split view shows an SSH-backed virtual display using Xvfb, Openbox and a separate browser profile in `~/.local/state/dsh-xixi`. No public desktop port is required. Switching apps takes control. Return control to Xixi to resume assistant actions. Each command and gesture requires owner confirmation. Images require a vision-capable model for agent observation. Commands time out after 28 seconds. Check interrupted work before retrying.

## Privacy and limits

Use a trusted, single-owner DSH environment. Ordinary sessions are in scope by default. Restrict access with `allowedWorkspaceIds` and `allowedTargetSessionIds`. The plugin stores credentials in DSH private storage without additional encryption. Tool outputs, notes and screenshots may enter model context and session history. Keep credentials out of chat. Takeover covers managed actions and cannot sandbox other tools or stop work already dispatched. Scheduled follow-ups require DSH to be running.

## Development and licensing

Run `pnpm run build:client` after editing the Web client, then `pnpm test`. Commit the generated bundle with the source changes.

Code and original documentation use [Apache-2.0](LICENSE). Artwork by [YunYueSama](https://github.com/YunYueSama/codex-deepseek-pet) is separately licensed. The portrait was cropped and resized, and selected animation rows were re-encoded. Retain [the artwork license](assets/xixi/LICENSE-YunYueSama.txt), attribution and [notices](THIRD_PARTY_NOTICES.md).
