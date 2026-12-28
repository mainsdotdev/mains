# Mains for Android

A native Kotlin client for a paired Mains computer. It uses Jetpack Compose and Material 3, supports English and Turkish, and follows the system light or dark theme. The Expo client stays in `apps/mobile`.

Pair using a QR code or a pasted link, or try the local demo. Home shows a time-based greeting, up to three managed cards when available and a composer. Opening a card lets you review and add its text to a draft. Choose Chat, Work or Code, then a provider and optional model. Code requires an available local workspace. Work and Chat can use an optional project.

Open the sidebar to browse pinned chats, projects and recent conversations by mode. The activity filter includes running or queued chats and chats waiting for a tool permission, question or form. The app fetches up to 100 recent conversations plus supported pins. Each conversation opens at its latest messages and supports browsing in both directions. Tap **Activity** to browse these chats across modes, grouped by the last update in your local time zone. The gear at the bottom opens computer settings. Use the search button next to it to find a conversation.

The app follows Android’s light or dark theme. The home screen stacks suggestions when more than one is available. Tap the stack to expand it, then tap a card to preview its contents. The controls at the top right open mode, provider and model settings. Tap the message field to reveal conversation controls, or use **+** to choose attachments and plugins.

Tap the microphone in an empty composer for Android dictation. Mains asks the system speech service to prefer offline recognition. The service decides whether audio is processed locally. Its result fills only the original empty draft. Review the text and tap Send when ready. This requires an installed speech service.

## Atlas

Open **Atlas** in the sidebar from Chat, Work or Code. Your current chat, draft and mode stay in place. The paired computer combines saved pages, bookmarks, files and images with automatic uploads and outputs from Work. Search by text, combine **Favorites**, **Tags** and **Collections**, or scroll across the filters for file type and source. Results use one 50-item page at a time.

- Tap the star to add or remove a favorite. Tap a tag on a card to filter by that tag.
- Use the item menu to select existing tags or create a new one. Each item allows 30 tags and each new name allows 64 UTF-16 units. If the computer detects an intervening edit, the draft stays open. **Reload tags** replaces it with the current selection.
- **Move to collection** uses the existing Mains project list. **No collection** removes the saved item from a project. Both actions leave the source conversation in place. Create projects on the computer.
- Tap **+** to save a web bookmark. Use **Save to Atlas** in a file preview to keep an automatic file, eligible page asset, output or sent attachment before organizing it. Android sends a version and one source identity. The computer verifies membership and retains the selected version. If delivery is uncertain, **Check change** uses the same command ID and arguments. Only one Atlas write can be outstanding per session.
- Open a file to preview, download or share it. Android uses the same verified 128 KiB transfers, 100 MiB limit and temporary file cleanup as Outputs. Pages display one read-only Markdown part of up to 16,384 Unicode scalars. Later parts use the original version. Refresh to start from the current version. Only stored Atlas identities can request page media.
- The paired phone keeps the first library and favorites pages, their collection labels and visited Markdown parts in a disposable, encrypted 2 MiB cache. Offline browsing and search cover that subset. Files, covers and thumbnails need a connection. Forgetting the computer clears its cache.

Try **Demo → Atlas** to preview sample media, save a generated file, edit tags and move an item between collections. Demo changes stay in memory.

## Finding and organizing chats

Tap **Search conversations** in the sidebar. The paired computer searches titles, goals and messages across modes, including conversations outside the recent list. **Show more** loads another page of up to 25 results. The phone also checks the names and branches of loaded workspaces. Tap a message result to read the highlighted match in context. **Latest messages** returns to the live conversation.

When the computer or its search service is unavailable, the phone can search saved titles and text. The encrypted search cache keeps up to 100 sidebar entries plus an older selected chat, with a bounded text window for up to 20 opened conversations. Each window holds at most 400 messages and 131,072 UTF-16 units. Live streams, interactive requests, attachments and tool data are excluded. Saved matches open read-only. The cache uses Android Keystore, is excluded from backups and is removed by **Forget computer**.

Long-press a sidebar row or tap the title or **…** in the open chat. **Pin chat** moves the chat to Pinned within its mode. **Unpin chat** returns it to its group. **Rename chat** accepts up to 240 UTF-16 units after trimming. Pinning and renaming require support on the paired computer. Code pins also require workspace support. **Archive chat** asks for confirmation, pauses the phone queue for that chat and removes it from the sidebar and search without deleting its history on the computer. Stop active replies first.

If the connection drops during a change, **Check change** resubmits the original command with the same receipt ID. This can complete a change that never reached the computer. Pending changes stay in memory and are never retried automatically.

### Projects and permanent deletion

In **Chat** or **Work**, expand or collapse a project in the sidebar. The compose icon beside its name opens a new chat in that project and shows its recent conversations. You can also search for the project by name. A shortcut keeps its own in-memory draft and files per project and space. Choosing a project from the ordinary home composer keeps your current draft. The computer manages the project list, including creating, renaming and retiring projects.

Open a chat’s options and tap **Move to project**. Search by name, select a different project, or choose **No project**. The current destination is checked. The chat keeps its ID, space, history, draft, queue and pin. The phone refreshes membership from the computer after a change, including a receipt check. Code chats stay in their workspaces.

**Delete chat** is available in all three modes. It requires confirmation and permanently removes the chat and its chat files on the computer. Stop any active reply and resolve pending deliveries first. Only after confirmation from the computer does the phone remove that chat’s saved messages, drafts, file references and queue. If the result is uncertain, **Check change** can complete the deletion. Archiving preserves the draft instead.

To try this locally, open **Try the demo** and move **A slow morning in Istanbul** to **Ideas**. Open Ideas using its compose icon. Use **Delete chat** on a sample conversation to try the confirmation. Leaving and reopening the demo resets the sample data.

### Code workspaces, Git branches and worktrees

In **Code**, expand a project to see its workspaces and checked-out branches. Tap a workspace to see recent chats and start a conversation there. This shortcut keeps drafts and attachments separate by workspace and space. On the ordinary Code home screen, **Choose workspace** keeps the current draft while changing its destination. Search by project, workspace or branch. A missing folder or a read-only replica cannot receive new messages.

Long-press a workspace or tap **…**. Management requires a connected computer advertising `mobileWorkspaceManagement`. Older hosts can still show workspace and branch information.

- **Pin workspace** moves the workspace to the top of Code. **Unpin workspace** returns it to the project.
- **Rename branch** applies to the checked-out branch. Mains checks the original name before renaming. Detached HEAD, the base branch and the project's default branch cannot be renamed. Branch switching is outside the mobile command set.
- **New worktree** asks the computer to create a separate branch and working folder for the project. The computer chooses the names and location and may run the project's setup script. Open the new workspace from the refreshed sidebar.
- **Archive workspace** removes it from the active list and may run the project's archive script. **Delete workspace** removes the Mains record and leaves the Git checkout on disk. Both ask for confirmation. Finish active replies and resolve queued messages first.

If a reply is lost, **Check change** reuses the original command ID. It can complete a request that never reached the computer. Reconnecting alone never resubmits the change. To try these actions without touching a repository, open **Try the demo**, choose **Code** and open **…** beside **Search improvements**.

## Reading long conversations

Scroll toward the top to load earlier messages or tap **Load earlier messages**. Scroll back down to read later pages. The arrow above the composer jumps to the newest reply and resumes live updates. Opening the keyboard, loading Markdown or receiving a background refresh does not request another page. If navigation fails, the current messages stay visible and **Refresh** retries the same direction.

The phone keeps one mobile conversation window. The computer selects the prompt boundaries, normally moving by 20 prompts with up to 60 in a window. Each request uses `runs:getHistory` with `profile: mobile` and `conversationWindow: true`. The reader retains the first shared visible message and its offset. Disjoint pages meet at the nearest edge. While reading, refreshes use the current lower and exclusive upper bounds. If a dense window omits activity, tap **View omitted activity** above the messages to page through that range without moving the conversation. Older computers without boundaries can still show the latest messages.

In **Try the demo → Chat → Release journal**, browse 28 days of notes. The demo uses smaller pages so you can test both edges with a few swipes. Search for **day 13** to open a message in context.

## Forking a conversation

Tap **Fork from here** below a completed Codex or Claude reply to open a separate conversation through that reply. You can choose an older page, a message found in search, or a reply inherited from a previous fork. Tap the conversation title and choose **Fork entire conversation** to include the whole session. For providers or computers with only whole-session support, the latest reply offers that same action.

The computer creates an idle session with the original provider, mode, workspace and settings. Write a message when you want to continue. The draft, pending attachments and queue stay in the source chat. Use Android Back to return to the original reading position. In the demo, try forking **Release journal** at day 26 and check that the new conversation ends there.

The computer must advertise `idleConversationFork` and the source must be local and inactive. A Codex fork uses a completed provider turn ID. A Claude fork requires `claudeMessageFork` and a saved report. The phone sends only the local artifact ID as its boundary. The computer resolves the provider message. If the result is uncertain, check the banner in any conversation or on Home. New sends wait for confirmation. The original request and its command ID remain in memory across reconnects until the result is resolved, the pairing or account changes, or the process exits. Once the computer confirms creation, **Open** only retries loading that conversation.

## Switching between Codex and Claude Code

In an open conversation, tap the provider icon beside the model or choose **Switch provider** from the chat menu. Confirm the destination before sharing context. The paired computer must advertise `mobileHandoffInPlace` and return an available destination for this chat. Finish the active reply, resolve pending actions and clear the phone and computer queues first.

The switch keeps the conversation ID, project, previous messages, draft text and attachments. Provider-specific selections leave the draft. The phone reloads the model and settings from the computer. Earlier replies use the provider recorded for their turn. A **Handoff** divider appears at the first prompt from a different provider when consecutive turns identify both sides. On older hosts a single known previous provider can identify prior turns.

If the connection drops, **Check change** uses the same command ID. The phone checks the current provider before allowing another send. In the demo, open **Keyboard shortcuts for search**, switch to Claude Code and send a follow-up.

## Messages and tools

### Skills, plugins and commands

In a new or existing chat, tap the attachment button and choose **Plugins**, or type a prefix at the beginning of a word. Keep typing to filter names and descriptions.

- `@` starts with plugins and also lists computer apps, skills and commands.
- `$` starts with skills and excludes slash commands.
- `/` starts with commands. Choosing a command inserts editable text such as `/review`.

Selected skills and plugins appear as named labels. Backspace at the end of a label removes the whole selection. Pasting a name inserts ordinary text. Sending, queueing or steering a message uses the selected names as `$name` and sends their matching `contextSkills` metadata. Changing provider or Code workspace removes incompatible selections.

The two lists load independently from the computer when the picker opens. A `providers:skillsUpdated` event refreshes the open picker. If one read fails, the most recent successful list for that provider and workspace stays available with a retry action. The app holds catalogues for up to eight scopes in memory and never opens computer-side file paths. The demo provides sample entries and simulated replies.


Assistant replies use a native Compose renderer powered by CommonMark with GFM tables, task lists and strikethrough. It supports headings, lists, emphasis, block quotes, inline code and horizontal scrolling for tables and code. Tap the copy icon to copy a code block. HTTP and HTTPS links open on tap. HTML stays literal. Markdown image references use their alt text and never trigger remote fetches. Large or deeply nested Markdown falls back to selectable text.

Tap a tool group and then a call for its command, duration, inputs, output, errors or file changes when available. Progress events are tied to their tool IDs. Deferred message bodies, inputs and outputs use the selected run and validated Unicode page offsets. Tool details are read-only.

### Reply actions and live activity

Tap **Copy** beside **Fork from here** to copy the original Markdown. **Copy current text** captures the visible stream at the time of the tap. For a deferred reply the phone reads and validates all message pages first. A reply larger than 262,144 UTF-16 units requires selecting a smaller section. A failed read leaves the clipboard unchanged.

Earlier replies and completed calls share a summary above the final reply, including turns with only tool calls before the answer. Tap the summary to expand or collapse them. Failed and active calls, decision cards, agents and file changes remain visible. A search hit opens its section. Work you watch live stays expanded after completion until you collapse it. Reopening the chat starts compact.

While a provider is working, the activity line shows a short foreground thinking update or the active tool. It yields to streaming text, visible tool activity and pending decisions. Only the latest four live thinking labels are held in memory, each up to 240 Unicode code points plus an optional ellipsis. They are excluded from saved messages, search and the clipboard. Later foreground output can settle a stale running tool in the display. Ongoing progress and explicit background task state take precedence.

### Outputs

Open the **Outputs** icon next to the conversation title when the computer has files for that chat. Tap a file to preview a PDF, image, Markdown or UTF-8 text. Long text uses 64 KiB pages. **Download** creates a copy in Android Downloads. **Share** opens the system chooser with read access to that file. For other formats, tap **Get file** to download a temporary copy, then choose another app, save or share it.

The phone fetches metadata through `runs:listOutputs` and skips empty pages. It reads files up to 100 MiB through `runs:readOutputFile` in chunks of at most 128 KiB. Each chunk must match the selected version, size and offset. The reader discards partial files on interruption and removes the private temporary copy when closed. A saved copy in Downloads stays there.

Tap a local Markdown link in a message or document to open the uniquely named output of the same chat. If several files match, choose one from Outputs. Chat and Work can also read linked Markdown through `runs:readTextFile` up to 2 MiB. Code permits this fallback only on a writable Antigravity chat. Computer paths are never opened as Android paths. Ordinary HTTP and HTTPS links still open in an external app.

Try **Demo → Chat → Launch files** for a collapsible reply, a launch brief PDF, a cover image and a Markdown checklist. Send a follow-up to watch the thinking indicator give way to the reply. The sample media comes from `../ios/Sources/MainsCore/Resources/DemoMedia` at build time.

### Subagent activity

Open the agent count in the transcript or above the composer. The list groups working and idle agents, completed tasks and those that need attention. Select an agent to inspect the original task, follow-ups, child tools, live replies, elapsed time, result and any errors. These details are read-only.

The list covers the loaded mobile history window. A launch can finish while its agent keeps working. Continuations update the same agent using the provider's task identity. A search hit shows the saved activity at that point without new live replies. The phone retains up to four live child messages per transcript. Longer saved replies load in place from `runs:readHistoryContent` when visible. Child messages and tool output stay out of the main transcript and its offline cache.

Choose **Try the demo → Chat sidebar → Subagent review**. Select **Security** or **Tests** for a completed task. Send `/agents` in that sample conversation to replay the two local tasks. No commands run on your computer.

### Git diffs and changed files

Completed Code and Work replies with saved changes show a file summary below the reply. Expand the list to see the remaining files. Tap a file for a read-only comparison with old and new line numbers, changed words and the gaps between edits. Back returns to the same place in the conversation. The card marks shared files, renames, undone changes, incomplete patches and file lists that require the computer. Binary files have no text comparison.

The summary comes from the mobile history window and refreshes on `runs:diffUpdated`. A search result only shows changes completed by the end of that history window. Opening a file reads the stored turn patch through `runs:readHistoryContent` with source `turn-diff`. The phone matches both Git paths and keeps a single page of up to 160 rows or 32,768 Unicode code points. Very long rows are shortened with a notice. Previous and Next use bookmarks in the patch. No patch text or file list is written to the saved chat cache.

To try it locally, choose **Try the demo → Code → Android pull request** in the sidebar. Open **Search.kt** to review two edits or **queries.txt** to navigate between two pages. The expanded list also includes a renamed document, a deleted file edited by another task and a binary image. The demo uses prepared data and leaves your repository untouched.

### Math

Assistant messages and expanded message bodies support inline `$…$` and `\(…\)` and display `$$…$$` and `\[…\]` math. Code, escaped delimiters and ordinary prices remain literal. The Android build packages the pinned KaTeX files, WOFF2 fonts and license from `../ios/Resources/Math`. Keep that directory available when building.

Only math sections use an embedded WebView. It loads a fixed local page, blocks network, file and content reads, and runs KaTeX with trust disabled. Top-level code blocks retain their native copy controls. Unsupported expressions remain readable as text. The parser limits input to 128 KiB and 128 expressions per message. Long or complex messages and devices without WebView can fall back to native text.

### Tool permissions

Open a conversation marked **Tool permission** in the sidebar. Tap **Review** above the composer to inspect the tool, arguments, remaining time and any warnings. Choose **Deny** or **Allow once**. Eligible Codex requests also offer **Allow for this session** with a separate confirmation. The app offers no persistent grants. Requests that Claude could not check automatically allow a single call only.

The phone refreshes pending requests on foreground connection, selection and approval events. A fresh lookup verifies the reviewed request before sending a decision. Read-only chats and expired requests cannot be answered. After uncertain delivery, **Check delivery** uses the exact same command and receipt ID. This can deliver a decision that never reached the computer. No automatic retry occurs. Pending decisions stay in memory only.

Open **Try the demo** and choose **Tool permission and math** in the Chat sidebar. Its simulated command never executes. Leave and reopen the demo to reset it.

### Questions, forms and plans

Open **Try the demo → Chat sidebar → Questions, form and plan**. Select workshop topics, complete the form, answer two questions and review the plan. All steps are simulated on the phone. Reopen the demo to start over.

- **Answer** supports single and multiple choices, option descriptions and custom text when offered. Secret text is masked. Secret requests use a secure sheet and the tool inspector hides marked secret inputs and results.
- **Fill in** supports flat MCP forms with defaults, text, numbers, integers, checkboxes, single and multiple choice fields, required values and field validation. **Cancel form** and **Decline** send distinct responses. Nested or unsupported schemas need the computer. Patterns use RE2/J. Explicit **Open and accept** opens a valid HTTP(S) link in an external handler before accepting the request.
- Codex question sets appear after any pending tool requests. Go back and forth, type custom answers or dismiss the set. A newer ordinary prompt supersedes earlier questions.
- Expand a plan in the transcript to read Markdown and view deferred content. **Apply plan** and **Dismiss** are available for the latest pending plan on computers advertising `mobilePlanDecision`. An active Claude ExitPlanMode decision also requires the matching live request and approval token. Other plans require an idle conversation. Sharing answers with Codex or applying a plan uses the same provider consent as sending a message.

Drafts and pending decisions stay in memory. Closing a sheet can discard edits. After uncertain delivery, checks for a Codex answer or a plan decision use `checkOnly` with a new command ID. A question dismissal and broker responses reuse the original receipt and payload. No decision is retried automatically.

## Attachments

Use the paperclip for **Files**, **Photos** or **Camera**. A draft accepts up to five files, at most 2 MiB per file and 2,800,000 base64 characters across the batch. The photo picker and camera resize and re-encode images as JPEG. The Files picker keeps original bytes. Review or remove individual files before sending. You can send files alone, start a new chat with them, or add them to a follow-up. An import failure leaves the previous draft intact.

Only the selected data, name, type and MIME type go into the receipt-backed send. Draft attachments are held in memory. A camera capture uses a private temporary file. The chat shows stored attachment metadata, with thumbnails fetched by run and attachment ID. Tap to preview an image, a PDF or UTF-8 text up to 2 MiB when the host supports the required attachment reads. Document previews verify the version and offset of every chunk. Other files display metadata.

In **Try the demo**, open **Search by title** in the Chat sidebar to try a Markdown reply, copy a Kotlin example and inspect sample Edit and Bash results. The demo keeps the last eight uploaded files in memory until exit.

## Sending and live replies

The app asks for confirmation before the first send to each provider in a session. It supports starting a conversation, replying to an existing one and stopping an active response. Replicas are read-only. The demo simulates replies and never contacts a backend.

The client keeps a WebSocket open in the foreground, reconnects on a network failure and reloads the directory and selected history. Cumulative live updates and saved history share a stream ID. Drafts, consent and pending command IDs live only in memory. A lost acknowledgement keeps the draft. For up to one minute a manual retry can submit the same immutable command with the original receipt ID. This can deliver a request that never reached the computer. For uncertain outcomes check the conversation on the computer before sending again.

### Model and permissions

Tap the message field to show the model. Tap its name, then tap **Model** to search the computer’s catalogue. Choose a supported reasoning level, Thinking or speed option. **Save** applies the final selection. In Code mode the same panel offers permissions for the current provider. Codex uses the selected workspace’s policy, including named profiles. Antigravity uses the modes reported by the computer. In Code or Work, Codex offers Goal mode. In Code you can also switch to Plan mode.

Home preferences are scoped to the paired account, space and provider. The preferences cache stores only the model and supported settings in encrypted storage outside Android backup. Forgetting the computer removes the cache. A new chat includes its settings in the first message. In an existing chat **Save** updates that conversation through `runs:updateConversationSettings`. Provider defaults stay unchanged. If a save cannot be confirmed, **Check settings** uses the original request and command ID before another save or message can proceed.

### Codex goals

Select **Codex** in **Work** or **Code**. In Code, choose a workspace. Tap the message field and use the target icon beside the model, or open the model settings, enable **Goal mode** and save. Write the objective and send it. The paired computer uses the message to establish a goal when there is no unfinished goal in that conversation. Turning on Goal mode turns off Plan mode. New conversations start with both switches off.

A card above the composer shows the latest objective and whether Codex is pursuing it, paused, blocked, complete or at a budget or usage limit. Tap the objective to read a longer summary. Token and time totals appear when supplied by the computer. Goal updates are read again on selection, reconnection, status changes and `providers:mobileGoalChanged` events. A temporary read failure preserves the last confirmed summary with a refresh button.

- **Pause goal** and **Resume goal** control the objective. The current response has its own Stop button.
- **Edit goal** replaces an unfinished objective with up to 2,048 Unicode code points. If the computer supplied only a shortened preview, enter the full replacement.
- **Clear goal** asks for confirmation and keeps the conversation and its messages. Turn off Goal mode before sending another message if you do not want a new goal.

The card requires `mobileGoalSummary` and an available local Codex conversation. The actions also require `mobileGoalControls` and a revision. The computer checks that revision before applying each change. If delivery is uncertain, **Check goal change** reuses the original command ID and payload, even after leaving the conversation. Checking can complete a change that never reached the computer. The phone fetches current status after confirmation. Goal summaries and pending changes stay in memory.

To try it offline, open **Try the demo → Work → Launch checklist** and resume the paused goal. The demo simulates usage. To create a new one, select Codex in a new Work conversation.

### Message queue

During a Codex, Claude Code or Antigravity reply, type another message or add files and tap **Add to queue**. Open the strip above the composer to edit, remove or reorder messages by dragging the handle or using the arrows. Saving or canceling a queued edit restores your normal draft and files. Model and permission edits made here apply to that queued message. **Steer now** sends a waiting message to the active turn using the turn’s existing settings. Other providers require waiting for completion or stopping the reply.

The phone sends one waiting message after each successful turn, including when you open another conversation. The app verifies the account, provider, space and run state again before sending. Stopping, failure, losing the connection or backgrounding the app pauses delivery until **Resume**. **Check delivery** checks the original message ID and can retry the same request with the original receipt. Phone queues, attachments and draft backups live only in memory and are lost if the process ends or the pairing is removed. Across conversations the queue holds up to 32 messages and 32 MiB of UTF-8 text and base64 file data.

**Queued on computer** is a read-only view supplied by compatible computers. Those messages stay on the computer, which handles delivery. The preview expires without updates.

To try the queue locally, open **Try the demo → Chat sidebar → Questions, form and plan**. Queue two follow-ups while the first question is waiting, reorder them, then try **Steer now** or stop the response and resume the queue.

## Run

Open this directory in Android Studio. Use Android SDK Platform 37.0, Build Tools 37.0.0, Platform Tools and the bundled JDK. The app requires Android 10 (API 29) or later. Use the checked-in Gradle wrapper from this directory.

On macOS, a shell that has not loaded your Android environment can use the following defaults.

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$JAVA_HOME/bin:$PATH"
./gradlew :app:assembleDebug :app:testDebugUnitTest
```

Start an emulator from Device Manager or connect a development phone. With one target connected, run the following commands.

```sh
./gradlew :app:installDebug
adb shell am start -n dev.mains.android.dev/dev.mains.android.MainActivity
```

**Mains Dev** installs as `dev.mains.android.dev`. The unsigned release configuration uses the provisional ID `dev.mains.android`. Confirm the publishing identity and signing history before any Play rollout. The existing Expo package uses `dev.mains.mobile`.

## Pairing

Create a pairing code in device settings on the computer. Scan the QR using Google Play services or paste the full `mains://pair#…` link. Review and select the computer address before connecting. On Android 17 or later, grant nearby device access for direct LAN connections. A physical phone is recommended for camera and LAN tests.

Release requires HTTPS and WSS. Debug also supports local development over HTTP and WS on a trusted network. Never log or commit real pairing links or tokens. The endpoint, computer ID, name and device token are encrypted with an Android Keystore key in a file excluded from backup. Forgetting a computer removes the local pairing. Revoke access on the computer to invalidate the token.

## Local integration test

The loopback fixture imports the shared TypeScript channels and WebSocket codec from `packages/contracts/src`. It uses Node 24 and the `ws` dependency from `apps/server`. Install the server dependencies from that directory first if needed. No real credentials, workspace, database or AI provider is used.

Run `node scripts/mock-backend.mjs` in one terminal. In another terminal in this directory run the following command.

```sh
MAINS_ANDROID_FIXTURE=1 ./gradlew :app:testDebugUnitTest --rerun
```

For the Android Studio emulator, paste this test link into Mains Dev. The emulator maps 10.0.2.2 to the host loopback interface.

```text
mains://pair#code=android-test&endpoint=http://10.0.2.2:18789
```

Choose **Pair**. Open the sidebar, select **Android preview** and send a follow-up. The response should grow in place and appear once when saved. Try a new chat and stop it mid-reply. Send `/approve` for a simulated edit permission, `/math` for a streaming formula, `/form` for a contract-validated MCP form, `/plan` for an inline plan, `/agents` for a live child message followed by a paged result or `/outputs` for live thinking, a tool call and a multi-chunk Markdown file. Try pinning and renaming a chat, then archive it. Try moving a chat into **Roadmap** and back to **No project**. Rename a chat to `Lose rename receipt` to simulate a disconnect after a successful write. Deleting a fixture chat titled `Lose delete receipt` similarly drops the deletion response. Reconnect and tap **Check change**. The fixture also understands `/refuse` to reject a request and `/disconnect` to drop the connection after acceptance. It holds conversations in memory until restarted. Choose **Forget computer** and stop the fixture.

For a handoff recovery test, start a Codex chat with `Lose handoff receipt`. Wait for the reply to finish and switch to Claude Code. The fixture drops the connection after recording the change. Once reconnected, use **Check change**, then choose GitHub using `@` and send another message. The chat keeps its ID and shows the earlier Codex reply.

For goal recovery, enable Goal mode in a new Codex Work conversation and send `Lose goal receipt`. Tap **Pause goal** during the response. The fixture records the pause and disconnects. Check the change once reconnected.

The fixture keeps Git state in memory. Create a worktree under Mains, rename its branch to `fixture/drop-reply` and request another worktree from it. The fixture disconnects after creating the second worktree. Reconnect and tap **Check change** to recover the receipt. Exactly two worktrees should appear. Restart the fixture after manual changes before running automated tests.

### Cross-client check

The optional shared fixture suite checks provider and workspace skill discovery, slash commands, skill metadata on sent prompts, starting a Work chat in Kitchen Notes, pagination across 140 chat results, a message match outside the recent list, home cards, model and permission metadata, settings receipts, desktop queue previews, steering and queued delivery, live replies, a Codex grant, a Claude denial, a secret question and answering or dismissing async questions. It runs against the iOS project's unmodified loopback WebSocket server. In a second terminal start `MAINS_FIXTURE_PORT=18792 node scripts/mock-backend.mjs` from `apps/ios`. Initialize its home-card scenario using the iOS fixture's test pairing endpoint, then run the tests from `apps/android` while both test servers are running.

```sh
curl -fsS http://127.0.0.1:18792/pair -H 'Content-Type: application/json' \
  -d '{"platform":"ios","deviceName":"Test","code":"ios-test-home-cards"}' -o /dev/null
MAINS_ANDROID_FIXTURE=1 MAINS_IOS_FIXTURE=1 ./gradlew :app:testDebugUnitTest --rerun :app:lintDebug
```

The optional media test needs a second instance of the iOS fixture. Run `MAINS_FIXTURE_PORT=18793 node scripts/mock-backend.mjs` from `apps/ios`, then initialize the media scenario. The full suite checks a multi-chunk PDF, an attachment thumbnail, an error, an edit diff and deferred output against this instance.

```sh
curl -fsS http://127.0.0.1:18793/pair -H 'Content-Type: application/json' \
  -d '{"platform":"ios","deviceName":"Test","code":"ios-test-media"}' -o /dev/null
MAINS_ANDROID_FIXTURE=1 MAINS_IOS_FIXTURE=1 MAINS_IOS_MEDIA_FIXTURE=1 ./gradlew :app:testDebugUnitTest --rerun :app:lintDebug
```

The workspace tests also read the iOS fixture’s Mains project, the `main` and `master` branches and their folder availability. This fixture omits the mobile workspace management capability, so the tests verify that write actions remain unavailable.

The optional diff test resets a dedicated copy of the iOS fixture. Start `MAINS_FIXTURE_PORT=18794 node scripts/mock-backend.mjs` from `apps/ios`. From `apps/android`, run the command below. The test opens the initial conversation, triggers a change event and verifies the historical summary and multi-chunk Unicode comparison.

```sh
MAINS_IOS_DIFF_FIXTURE=1 ./gradlew :app:testDebugUnitTest --tests '*TurnChangesTest' --tests '*FileDiffTest' --rerun
```

The optional history suite uses a dedicated iOS fixture on port 18795. It resets the fixture for overlapping and disjoint pages, a new reply while reading and a dense window with 451 tools. Run `MAINS_FIXTURE_PORT=18795 node scripts/mock-backend.mjs` from `apps/ios`. From `apps/android` run

```sh
MAINS_IOS_HISTORY_FIXTURE=1 ./gradlew :app:testDebugUnitTest --tests '*HistoryTest' --tests '*HistoryFixtureTest' --rerun
```

The fork tests use the Android fixture for target validation and an independent iOS fixture for Codex and Claude receipt recovery, inherited history and refusal. With the Android fixture running, start `MAINS_FIXTURE_PORT=18796 node scripts/mock-backend.mjs` from `apps/ios`. Run the following command from `apps/android`.

```sh
MAINS_ANDROID_FIXTURE=1 MAINS_IOS_FORK_FIXTURE=1 ./gradlew :app:testDebugUnitTest --tests '*Fork*' --rerun
```

The output tests also use a dedicated iOS fixture on port 18797. Run `MAINS_FIXTURE_PORT=18797 node scripts/mock-backend.mjs` from `apps/ios`. With the Android fixture also running, use this command from `apps/android` to test live thinking, file links, missing outputs, a 3 MiB text download, a multi-chunk PDF and cancellation.

```sh
MAINS_ANDROID_FIXTURE=1 MAINS_IOS_OUTPUTS_FIXTURE=1 ./gradlew :app:testDebugUnitTest --tests '*OutputsTest' --tests '*ReplyActivityTest' --rerun
```

The goal tests exercise the Android fixture and a dedicated iOS fixture on port 18798. Start `MAINS_FIXTURE_PORT=18798 node scripts/mock-backend.mjs` from `apps/ios`. The tests reset that fixture to verify usage, completion, editing, lost pause receipts, resume and clear. Run from `apps/android` with the Android fixture also running.

```sh
MAINS_ANDROID_FIXTURE=1 MAINS_IOS_GOAL_FIXTURE=1 ./gradlew :app:testDebugUnitTest --tests '*Goal*' --rerun
```

The Atlas tests use the Android server and a dedicated iOS fixture. From `apps/ios`, start `MAINS_FIXTURE_PORT=18799 node scripts/mock-backend.mjs`. With the Android fixture also running, run the following from `apps/android`. The tests cover library filters and pagination, stale tag revisions, collection changes, file transfers, offline cache limits and a dropped bookmark receipt.

```sh
MAINS_ANDROID_FIXTURE=1 MAINS_IOS_ATLAS_FIXTURE=1 ./gradlew :app:testDebugUnitTest --tests '*Atlas*' --rerun
```

## Source layout

- `app/src/main/java/dev/mains/android/core` owns pairing, encrypted storage, the WebSocket transport, command payloads, chat state, transcript reconciliation and the local demo.
- `MainsViewModel` owns the paired computer or demo session. The Compose lifecycle starts and pauses the connection.
- `ui` owns Compose screens and platform interactions. Resources include translations, themes, a vector mark from `apps/mobile` and icons adapted from the iOS registry.
- `app/src/test` covers pairing validation, Atlas, search and saved results, project drafts, moving and deleting chats, receipt recovery, settings and permissions, queued edits, ordering and recovery, targets, command identity, handoff, Codex goals, context selection and editing, forks, history, streaming, reconnection, tool permissions, form validation, question and plan decisions, delivery checks, math, Markdown, tool ordering, attachment limits and the optional contract fixtures.
