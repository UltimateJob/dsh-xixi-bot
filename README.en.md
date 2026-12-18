# DSH Xixi Bot

[![Tests](https://github.com/UltimateJob/dsh-xixi-bot/actions/workflows/test.yml/badge.svg)](https://github.com/UltimateJob/dsh-xixi-bot/actions/workflows/test.yml)
[![Code license](https://img.shields.io/badge/code-Apache--2.0-blue)](LICENSE)
[简体中文](README.md) · [Releases](https://github.com/UltimateJob/dsh-xixi-bot/releases)

Xixi is a personal assistant for DeepSeek Harness (DSH). She can create workspaces, write files, run commands, coordinate subagents and follow up on existing sessions. Connect your own server to watch her work in a cloud desktop alongside the conversation.

<p align="center">
  <img alt="Memory, subagents and background processes" width="32%" src="docs/activity.png">
  <img alt="Scheduled follow-ups" width="32%" src="docs/plans.png">
  <img alt="Personal preferences, cloud computer and connectors" width="32%" src="docs/settings.png">
</p>

These screenshots show the main branch with sample data in an isolated DSH Web instance. The layout may differ slightly in released versions.

## Installation

Set up a working model in DSH first. Packages are available on GitHub and [npm](https://www.npmjs.com/package/dsh-xixi-bot). Choose one installation method. See the [DSH plugin market guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.md).

### Install from GitHub

Make Git and pnpm available on the DSH CLI's PATH. The command selects the release tag. For Desktop, launch the application once and replace `web` with `desktop`.

```sh
dsh plugin --profile web add "git+https://github.com/UltimateJob/dsh-xixi-bot.git#v0.2.1"
```

[GitHub Releases](https://github.com/UltimateJob/dsh-xixi-bot/releases/tag/v0.2.1) also provides the tarball and SHA-256 checksums.

### Subscribe through the DSH plugin market

1. Open **Plugins → Discover → Add index source**. If you already use a market, choose **Manage index sources** from the index menu.
2. Paste the Git address below. Keep the default index path `index.json` and leave the Git ref empty to follow the default branch.

   ```text
   git+https://github.com/UltimateJob/dsh-xixi-bot.git
   ```

3. Select **DSH Xixi Bot**, review the version and source, then install and enable the plugin. Each release points to a specific Git commit. Refresh **Discover** to check for updates.

### Install from the public npm registry

For Desktop, launch the app once, then replace `web` with `desktop`.

```sh
dsh plugin --profile web add dsh-xixi-bot@0.2.1 --registry=https://registry.npmjs.org/
```

Once enabled, open **My Xixi → Start chat** in the sidebar. Click Xixi’s avatar to open the details panel. If the entry is missing after a command-line installation, restart the corresponding DSH instance.

When upgrading from `dsh-personal-bot`, back up your DSH configuration and data, then disable the old plugin before enabling this one. They share storage, a session identity and local endpoints. You may need to reset panel width and notification preferences.

## First steps

Ask Xixi which tools it can see, who controls the cloud desktop and how many plans are enabled. The current session reports tool availability, configuration and control separately. MCP and skill counts are unknown on hosts that cannot enumerate them. Configuration alone does not establish a live connection.

Open [New plan](docs/create-plan.png) to choose a date and recurrence. In Settings, use + to connect a service and the overflow menu to configure, test or remove it.

- **Start a project.** Try “Create a Weekly Reports workspace, write a report template and check the file.” New projects live under `$DSH_HOME/personal-bot/home`. Xixi can use native subagents for independent parts of a task.
- **Remember a preference.** Try “I prefer weekly reports to start with risks, followed by progress and decisions.” Xixi summarizes recent progress and extracts stable preferences and project facts you explicitly share. Expand **Activity → Long-term memory** to review, edit, add or remove entries.
- **Follow other sessions.** Ask Xixi to send a task to a specific session. If it is busy, the task waits in a queue. Review results in the original session or ask Xixi to follow up.
- **Desktop notifications.** On the main branch, opt in separately to task results, plan updates and approval requests under **Settings → Desktop notifications**. Existing receipts stay quiet on first use. Alerts hide conversation and action details. Click to locate the item, then review any approval in **Activity**. Keep the DSH client running. System permissions and background suspension can affect delivery.
- **Track progress.** **Activity** shows pending approvals and active tasks first. Select an empty subagent, background job or task result row to draft an instruction. Expand populated groups to inspect progress, outputs, skills, MCP tools, visited sites and source files. Quick actions replace the draft text and keep attachments and references. You decide when to send it.
- **Resume work.** On the main branch, **Checklist** shows four steps from the last list in the most recent 1,500 session events. Expand it for up to 30 steps. When Xixi is idle and the list is current, **Continue now** immediately requests a progress check and continuation under existing permissions. Your draft stays intact. Choose **Add instructions** to change the request first. If only **Resume task** appears, review and send the draft.
- **Find results.** Expand **Delivered files** to copy paths or reveal files on supported desktops. Deliveries are grouped by time. Search names and folders locally when the list exceeds four files. Intermediate files appear under **Working files**. Use the DSH cards in chat to download files.
- **Check project progress.** Xixi updates the checklist counts. Expand **Latest** for up to five action categories and timestamps from the checklist turn. Elapsed time covers only that turn. A command response does not establish that tests passed. Ask Xixi to check the files and distinguish verified work from outstanding checks.
- **Schedule a reminder.** Set one-off, daily or weekly follow-ups under **Plans**. Use the pencil to edit the task, time or recurrence. Drafts proposed by Xixi and paused plans stay inactive after edits until you enable them.
- **Manage access.** Configure GitHub, GitLab, Feishu, WeCom and email connectors in **Settings**. Review requests that need your approval in **Activity**.

## Plans and receipts

Plans use the DSH host’s time zone. If the host sleeps or DSH stops, each overdue plan runs once when scheduling resumes. Enabling an overdue plan also triggers it immediately. To skip that occurrence, edit the scheduled time first.

**Sent to Xixi** means the message entered the queue. **Turn finished** means DSH recorded a normal end to the model turn. Check the conversation for the actual outcome. Recurring plans keep up to ten run records. Changing the task text marks older records as **Before edit**. On restart Xixi checks the conversation log for missing receipts and avoids automatically resending uncertain deliveries.

The main branch also checks DSH’s durable queues. A pending task remains delivered even after five minutes. A plan removed from the queue shows that the occurrence did not run. **Check and resend** checks the receipt sent to Xixi and never repeats the original task. If a model hits its output limit, the panel keeps the partial reply and flags it for review.

## Following a project across turns

On the main branch, ask Xixi to build a project such as TideCalc in a dedicated workspace. After switching projects, open TideCalc under Recent projects in the activity panel. Review progress drafts a read-only request using its reference. For unfinished work, you can also draft a continuation. Edit and send the draft when ready.

- Tracking starts when Xixi creates or reopens a workspace with the workspace tool in that turn. Old chats are not backfilled. Opening multiple workspaces makes checklist attribution uncertain. Ambiguous names and IDs return no match.
- Up to 20 projects retain three turns each. Entries include identifiers, title, time, turn, status, checklist counts and up to five delivered filenames per turn. They exclude checklist text, file contents and command output. Removing a record keeps the workspace, files and chat.
- Delivery means DSH reported files. Verify the files and tests separately. After two minutes without a new step or operation receipt on an active task, the panel suggests checking the conversation. Long operations can be quiet.

## Automatic memory

For files confirmed by DSH in the same turn, Xixi strips matching local Markdown link destinations before screening the reply for a recent summary. The checklist activity log excludes command arguments and terminal output.

When you ask Xixi to remember a preference, Activity reports whether long-term memory changed. If a reply links to local files, Xixi may process just the explicit preference and omit the reply. Continuing immediately after a turn that saved memory may make one additional call to the same model. It uses only the screened final reply to refresh the recent summary, without consulting or changing long-term notes.

Automatic memory is on by default. Each eligible conversation turn triggers one extra call to the same model, which may incur additional charges. The request includes your text for that turn, Xixi’s final public reply and up to six screened, model-generated notes for comparison. Only local keyword matches are included, with newer notes winning ties. A turn with no matches includes no past notes. It omits tools, reasoning, images and raw tool results. The public reply can still contain information from tools.

For specific questions Xixi can retrieve up to six matching long-term notes by keyword. Different wording can miss a match. General agenda reads still include all available notes and plans.

Long-term notes need supporting text from your message. Xixi can skip greetings, one-off requests, sensitive turns or failed summaries. Existing notes remain available. Legacy automatic excerpts are excluded from recall. You can review and resave legacy long-term entries. Automatic updates leave manual entries untouched.

- **Find and correct notes** in **Activity → Long-term memory**. With five or more available entries, you can search locally using space-separated keywords. Editing or deleting a note also clears the recent summary when both were saved together and linked. Older versions did not record these links.
- **Memory options** lets you pause automatic updates, clear just the recent summary or confirm removal of all notes including legacy records. Clearing leaves chats, preferences, plans, the automatic memory setting, backups and any data already sent to your model provider unchanged. Pause updates to prevent future automatic notes.

## Optional cloud computer

You can use Xixi locally without a server. With a cloud computer, the split view shows a private 1280 × 800 desktop over SSH. No VNC, RDP or browser debugging port needs to be exposed.

Ask “Do you have a computer?” to check configuration and control. Ask “Can you connect?” to check SSH and desktop readiness without a screenshot. Viewing or operating the desktop requires images. While you have control, Xixi can only check status. Choose **Hand back** to resume. Restart DSH after upgrading so existing Xixi conversations can refresh their tools on the next turn.

### Automatic setup

Use a dedicated Ubuntu 24.04 x86-64 server with SSH password login and access to the Ubuntu and Google Chrome package repositories. The macOS or Linux host running DSH needs OpenSSH. For a server that only accepts public keys, see **Use an existing key** below.

1. Click Xixi’s avatar and open **Settings → Cloud computer → Connect**. Enter the SSH address, such as `cloud.example.com` or `cloud.example.com:2222`, and your username. The default port is 22. You can also ask “Prepare a cloud computer connection to cloud.example.com:2222 as ubuntu” to have Xixi fill in both fields.
2. **Enter your password once in the local or HTTPS DSH setup panel.** Select **Connect & install**. Keep passwords and private keys out of chat. When a new host prompts for trust, compare the SHA256 host key fingerprint with an independent source, such as the provider’s console or your administrator. Confirm only an exact match. Investigate any change to a previously trusted key.
3. The [installer](scripts/provision-ubuntu.sh) sets up Xvfb, Openbox, a file manager and fonts. It reuses a working native Chrome or Chromium installation. If needed, it installs Chrome on x86-64 using Google’s signed APT repository. DSH checks key-based login and retrieves a desktop image before saving the connection.
4. Open **Cloud computer** above the chat. Ask Xixi to describe the current browser window or take control yourself. Xixi needs a vision-capable model to inspect the screen. You can always view it manually.

| Initial login | Subsequent connections |
| --- | --- |
| `root` | Used only for setup. The installer creates an unprivileged `dsh-xixi` account and adds the public key there. It stops if it cannot verify an existing account with that name. |
| Regular account with `sudo` | Continues using that account. Setup needs `sudo` to accept the login password or run without a prompt. Choose permissions carefully. Passwordless `sudo` can grant remote actions administrative access. |

The password is used only for the initial SSH login and any required `sudo` authentication. The plugin does not store it as a connection credential. Protect the DSH host and the passphrase-free key it creates or reuses at `~/.ssh/dsh-xixi-bot_ed25519`. Setup leaves the SSH service configuration and firewall unchanged.

### Use an existing key

For an already prepared desktop, verify the host key using OpenSSH on the DSH host and check that you can sign in without a prompt. In the cloud computer panel, choose **Connect → Use an existing key**. Enter the SSH address, non-root username and key filename under `~/.ssh/` on the DSH host. Prepare Python 3, native Chrome or Chromium and the desktop dependencies listed in the [installer](scripts/provision-ubuntu.sh) yourself.

### View, take control and disconnect

- **Clicking the screen takes control and sends that click**. You can also choose **Take control** first. Switching apps takes control. Click a remote field to type or paste directly. Click chat to move keyboard focus and **Hand back** to resume assistant actions.
- The main branch supports double-click and right-click. After taking control, use the wheel over the pane you want to scroll. Keyboard input is bound to the remote window. If focus changes, refresh and click the intended field again. A window ID cannot distinguish tabs or fields in the same window.
- Live viewing retries up to three times after a transient network failure. Check the screen before repeating an uncertain action. Handing back invalidates queued input. Actions already received by the remote computer may continue.
- Unicode and long input use a temporary `xclip` selection on the server. This replaces the remote clipboard or terminal primary selection. Local clipboard content is used only for explicit paste events. Install `xclip` on older hosts for reliable Unicode support. Paste up to 2,000 characters at once.
- Xixi’s remote commands, app launches and gestures need approval in **Activity**. Each gesture uses a single observation and requires a fresh one if the window changes. Commands time out after 28 seconds. Use a separate job manager for longer tasks and check interrupted work before retrying.
- The virtual display uses `:87`. Browser data and the start page live in `~/.local/state/dsh-xixi/` on the server. The start page sends non-URL search terms to Bing when submitted. Closing the view stops image polling. Remote processes may keep running.
- Removing the connection leaves files, keys and browser sessions on the server. To revoke access, remove the matching public key from the remote desktop account’s `~/.ssh/authorized_keys`, close remote applications and review saved sign-ins.

## Privacy and limits

- On the main branch, reconnecting triggers status reads. Check the list and conversation before resubmitting an interrupted request. If two windows edit preferences, the second editor can compare the saved version with their draft.
- To reject delayed requests from older clients, the local store keeps the last 128 removed plan IDs and 128 removed manual note IDs. These random IDs contain no text. New forms also check revisions. Legacy submissions without a request ID cannot be reliably deduplicated.

- Screenshots, command output and memories may enter model context and session history. Remote privileges depend on the SSH account. Takeover blocks new managed actions. It cannot isolate other host tools or stop work already dispatched.
- Use a trusted, single-owner DSH environment. Ordinary sessions are in scope by default. Restrict access with `allowedWorkspaceIds` and `allowedTargetSessionIds` in the `personal-bot-host` configuration in `cordis.patch.yml`.
- The plugin stores connector credentials, memory, preferences, plans and tasks in DSH storage without additional encryption. Protect the DSH configuration directory and access links. Use least-privilege tokens and enter credentials in the settings panel.
- Activity reads up to 1,500 recent events and shows up to 30 entries per group. It displays sites and short command summaries. File records come from successful file tool calls and can miss writes performed in a shell.

## Compatibility and coverage

| DSH versions | Verified behavior |
| --- | --- |
| 0.2.0-rc.1, 0.2.0-rc.2, 0.2.2-rc.5 | Web startup, session creation and reuse, preferences, memory and tool detection. Older hosts may show Xixi in the regular session list. |
| 0.3.0-rc.1, 0.3.0-rc.3 | The same checks, plus [live model tests](https://github.com/UltimateJob/dsh-xixi-bot/blob/main/docs/validation.md) for session upgrades, memory and cloud control on rc.3. Layouts, draft replacement and the [cloud form](docs/cloud.png) use a mock model. |
| 0.3.0-rc.4 | Web restarts with both the tarball and the legacy local link. The [live reconciliation case](https://github.com/UltimateJob/dsh-xixi-bot/blob/main/docs/validation.md#rc4) covers independent review, interrupted work, file delivery and revision. |

The package accepts DSH 0.x starting with 0.2.0-rc.1. CI checks pinned hosts and both npm tags `latest` and `next`, since desktop releases may precede the default npm channel. Future API changes may still require updates. Use the CLI when Discover is unavailable.

Connector tests use local fixtures. A loopback SSH test covers fingerprint approval, password authentication and key reuse. Ubuntu package operations are simulated. Coverage varies with the model, third-party accounts and server environment. Clearing or pausing memory leaves the original conversation history intact.

## Development

Use Node.js 22.19 or newer, pnpm and the DSH CLI. The repository includes a built `client.js`. To work from source, link the local checkout to a development profile.

```sh
git clone https://github.com/UltimateJob/dsh-xixi-bot.git
cd dsh-xixi-bot
pnpm install --frozen-lockfile
dsh plugin --profile web add "link:$PWD"
```

Rebuild and verify the client after editing `src/client`.

```sh
pnpm run build:client
node scripts/build-client.mjs --check
pnpm test
node scripts/check-compat.mjs "$(command -v dsh)"
```

Commit the generated bundle with its sources and follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/). Keep real sessions, keys and login links out of commits, issues and screenshots.

For an isolated local UI test with a mock model, run `node scripts/dev-web.mjs --port 0`. Use `--dsh-bin` to specify the CLI. Finish with `node scripts/dev-web.mjs cleanup`.

## Licensing and credits

Code and original documentation use [Apache-2.0](LICENSE). See [NOTICE](NOTICE). This is an independent community project.

Character artwork, animation and derived icons by [YunYueSama](https://github.com/YunYueSama/codex-deepseek-pet) are separately licensed. The portrait was cropped and resized, and selected animation frames were re-encoded as WebP. Retain attribution, the [full artwork license](assets/xixi/LICENSE-YunYueSama.txt) and [third-party notices](THIRD_PARTY_NOTICES.md) when distributing those assets.
