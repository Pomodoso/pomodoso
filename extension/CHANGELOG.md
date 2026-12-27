# Changelog

## v1.4.9

### Today

- **This week** — A new section for tasks you want in sight but not for a particular day. They stay until you finish them or move them out, and don't count toward your priorities.
- **Today's velocity** — A bar above your tasks shows how much of today's list is done.
- **Choose where a new task goes** — The new task form has **Add to**: Backlog, This week, Today or Priority. Started from Today, it goes to Today.

### Schedule

- **See any day** — A week strip shows past and future days, not just today. Your meetings load as you move between weeks.
- **Your notes are safe** — Refreshing the calendar never removes a meeting that has logged time, notes or a project, and a calendar that fails to load no longer clears its meetings.

### Apps

- **A clock for your apps** — Apps can put a ▶ on their entries, like reading time in Bookshelf and Reading list. It keeps running with the popup closed, apart from the Pomodoro. Needs the updated apps.
- **Connect an app to a habit** — In an app's settings, choose a habit: time from the app's clock, or something you mark as done, counts toward it. Off until you turn it on, and the app never sees your habits. Needs an app that offers it, like the updated Bookshelf or Reading list.
- **Questions about earlier days** — Apps that track your days, like Happiness and Productivity, also ask about days you missed, up to a week back.

### Fixes

- **Settings reach your other devices** — Changing a setting on one device, like adding a task status, no longer gets lost or overwritten by another. If a status you added is missing after updating, add it once more. Update Pomodoso on all your devices.
- **Restored settings stay** — Settings from a backup are kept after the next sync.
- **Deleting a workspace forgets its calendar** — Deleting a workspace also removes its Google Calendar connection from this browser, so a new one with the same name starts without it.
- **App updates keep your entries** — With sync on, an automatic update waits for your other devices' changes first, so it no longer overwrites newer entries or settings.

## v1.4.8

### Apps

- **Reorder an app's options** — In an app's settings, move options up or down without renaming them.

## v1.4.7

### Tasks

- **Recurring tasks in their own list** — Tasks → **Recurring** manages your series. On Today, the day's occurrences show above your priorities, and the ones you finished or cancelled today stay listed, each with its own Undo.
- **A form for new tasks** — The + button on Today and Tasks opens the full form. Nothing is saved until you press Save, and Escape cancels.
- **New tasks go above finished ones** — A task added to Today lands before the first Done or Cancelled task, instead of at the bottom.
- **Cancelled looks cancelled** — A cancelled task shows a check in the cancellation color and a **Cancelled** label, so it no longer looks done.
- **The task header stays put** — In a task's detail, the title bar and its buttons stay visible while you scroll.
- **The task for this page comes into view** — When the open tab matches a task on Today, the list scrolls to it once.

### Apps

- **Kanban offers only open boards** — When you pick a board for a card, closed boards aren't offered; a card already linked to one keeps the link. Needs the updated Kanban app.

### Account

- **First sign-in keeps your choice** — Signing in on a new browser and choosing your cloud data no longer adds this browser's starter workspace to your account.

## v1.4.6

### Agents

- **Connect your coding agent** — Settings → Agents has a card to connect Pomodoso to Claude Code or another MCP client: copy the pairing command (Node 22+) or open the setup guide. Your agent can then plan your day, update tasks and log focus time, with only the permissions you choose; revoke it there anytime. Free includes 20 changes a day; reading is unlimited.
- **See your agents' daily changes** — Settings → Agents shows how many of today's agent changes you've used, with a bar, and when they renew (your midnight). At the limit it says so: your agents can still read, and changes, reports and App values resume when it renews. On Pro it says Unlimited.

## v1.4.5

### Apps

- **Apps can explain what to enter** — An app can describe its lists and fields in plain text, and the forms show it under each field. Apps that use it need Pomodoso 1.4.5 or later (app format 0.4).

### Timer

- **A Pomodoro finishes even with the popup closed** — The end of a focus session or a break is recorded by the extension itself, so it lands in your log and Today even if you never open the popup.
- **No more stray timer alarms** — An alarm left over from a timer you had already reset or restarted no longer ends the new one early.
- **Delete a single time entry** — In a task's time log, delete one entry you logged by mistake without touching the rest.

### Tasks

- **Safer task notes** — Notes that arrive from sync or an import keep their formatting, but raw HTML and images show as text, and nothing loads just by opening a task. Links still open on click.

### Calendar

- **Safer Google Calendar sign-in** — Pomodoso's Google key no longer ships inside the extension; signing in and staying signed in to Calendar now goes through Pomodoso's server, which keeps nothing. Nothing changes for you: Calendar stays connected after the update.
- **Backups no longer carry your Calendar sign-in** — An exported backup used to include Google's sign-in tokens. Now it doesn't: after restoring on another device, connect Calendar there again and pick your calendars. If you keep older backup files, or shared one, replace them with a new export; you can also remove Pomodoso's access at myaccount.google.com/permissions and connect again.

### Today

- **Challenges inside Habits** — On Today, challenges are a folding group under the habits, like Done. They start folded, and open by themselves when a run needs you to keep going or start over.

## v1.4.4

### Apps

- **Today keeps your order** — An app's list on Today, like Kanban's boards, shows them in the order you dragged them into in the app.
- **Publish an app you installed from a file** — In the app's settings, **Publish this app** opens your dashboard with its file ready in the publish form: pick public or private and publish. Your entries stay in the extension. The dashboard's Installed list has the same **Publish** button.
- **The web knows what you installed** — In the web dashboard, **Published by you** shows Installed (or Update) for apps already in this extension, instead of always Install.

### Habits

- **Your day at a glance** — Habits opens with a Today card: how many are done, your streak of days with every habit done, and the week as circles that fill a slice per habit and turn into a green check when the day is complete.
- **Done moves down** — A habit you finish shows its tick for a moment, then moves under **Done (n)**, so what's left is on top. On Today, the habit section shows the week's circles and the streak, and folds Done away.

## v1.4.3

### Apps

- **Put boards and cards in your own order** — In Kanban, drag a board up or down the list, and a card up or down its column or to a place in another. Alt+↑ / Alt+↓ does it from the keyboard. The order follows you to your other devices. App makers turn it on with `sort: manual` on a list or a board.

### Habits

- **Habit names stay whole** — A habit with wide controls, like a timer's − 0:00/15:00 + ▶, put them on their own line instead of squeezing the name to a word per line.
- **No more "No streak yet"** — A habit without a streak just leaves it out; the 🔥 shows once there is one.

## v1.4.2

### Today

- **The task for the page you're on stands out** — When the open tab is a task's ticket or one of its links, that task is highlighted on Today with "📍 On this page". If several tasks share the link, they all are.
- **Reorder apps on Today** — Drag an app's card to where you want it. The order follows you to your other devices.
- **Schedule a task for a day** — In a task's detail, **Schedule for a day**: tomorrow, next Monday or any date. It waits in the backlog with a 📅 and moves into Today on that day, or the next time you open Pomodoso if you didn't that day. Scheduling a later day takes it out of Today for now.

### Tasks

- **Links match the right page** — A task linked to ENG-41 no longer shows up on ENG-412, a link to a whole site no longer matches every page on it, and a GitHub `#7` no longer matches PR 7 in another repository.

### Projects

- **Projects in Settings** — Settings → Projects lists all your projects: edit, archive, unarchive or delete them, and create new ones. An archived project used to disappear from the project picker with no way back.
- **Clear a project's end date** — Emptying the end date when editing a project now removes it.

### Habits

- **A better unit picker** — Choosing a habit's unit opens a searchable list, grouped (count, time, units) and with a line on what each one is. Type a unit that isn't there and pick **Use "laps"** to use it, with no separate Custom field.
- **Archive habits** — Put a habit away from its ··· menu: it leaves Today, the habit list and Challenges, and keeps its history. The Habits tab lists them under **Archived**, where ··· → Unarchive brings one back.
- **Ended habits in one place** — Habits past their end date are under **Ended** at the bottom of the Habits tab (it was "Show closed").
- **Habits with a clock** — Choose *Timer* as a counter's unit and the habit gets a ▶. Press it and a clock runs under the habit; when it reaches the goal you get a notification and the habit is done, but the clock keeps going and all of it counts. Stopping early keeps the time so far, and ▶ again adds more, even once the goal is done. It runs on its own, next to the pomodoro.
- **Go again on an ended habit** — Restarting a challenge whose habit ended (or would end before the new run could finish) reopens the habit, instead of starting a run you couldn't log.
- **Challenges count from the day they start** — Turning a challenge off clears its start date on every device, so switching it back on later starts fresh instead of counting from the old run.

### Feedback

- **Tell us why you left** — Removing the extension opens a short, anonymous page asking why. Nothing about your account goes with it.

### Meetings

- **Calendar meetings keep their title and description from Google** — They're shown read-only in a meeting's detail, with where they come from, since every calendar refresh rewrote them and an edit there was silently lost. Notes, project, tracking and time logged are still yours to edit.
- **Safer meeting descriptions** — A description imported from Google shows as plain text, so an event can't put buttons or forms into Pomodoso.

### Data

- **Restored settings stick** — After importing a backup, the preferences it restores (timer lengths, week start and so on) win the next sync instead of being replaced by the account's older values.

## v1.4.1

### Today

- **Fold Habits, Challenges and Apps** — Tap a section's title to fold it. Folded, it keeps a one-line summary: "2 / 5 done", "2 / 3 active · 1 needs you", "4 apps". Challenges start folded, Habits and Apps open; each remembers your choice.

### Apps

- **Log one you forgot** — Forms for things that happen at a moment (a cigarette, a glass of water) now ask **When**, so you can log it at the time it happened, on an earlier day too. Editing one lets you move it.
- **Undo a tap** — Apps can show a **−** next to their counter, on Today and in the app, that removes the last one from today. Quit smoking has it.
- **Save the page you're on** — Bookshelf and Movieshelf can add the book or movie on the current page, with its title, link and cover image.
- **Several numbers on Today** — An app's Today card can show up to four numbers, two per row, in half the width like the other cards. Reading list shows what's left to read and what you read this week, month and year.
- **Pages in Bookshelf** — Note a book's pages and the page you're on. Its Today card shows the book you're reading: type the page you're on right there, with a bar against its pages and what you finished this month and year. Stats show the pages you read this year, pages a day, and how far you are into your current books.
- **Year in Pixels, twice** — Year in Pixels is now about happiness; productivity has its own app, Year in Pixels: Productivity. Updating moves your productivity states to the closest mood. Once you pick today's state, its Today card shows your year in pixels (tap **Change** to pick again).
- **New app: Year progress** — How much of the year has gone by, on Today and in its own screen with the month and week too. Choose in its settings how it looks: a bar, a ring, or one dot per day.
- **Installed and Browse apps, side by side** — The Apps tab has two tabs: your installed apps, and Browse apps to search the directory and install more (already installed ones say so and open directly). Installing from a file is a link under Browse.
- **New app: Kanban** — Boards with To do, In progress and Done, each opening full width in a browser tab: add cards to a column, move them (drag them, or use ‹ ›), delete them. Rename the columns or add your own in the app's settings. Today lists your open boards with their cards done out of all of them (0/3); tap one to open it. Link a board to one of your Pomodoso tasks (search them by name), and that task shows it with a button to open it.
- **Apps can open a full tab** — Any app can be opened full width from its screen (⤢), and apps with boards open them there by themselves.
- **A badge for app updates** — The Apps tab shows how many app updates are waiting for you. Small updates of apps set to update automatically now apply as soon as you open Pomodoso, not only when you open Apps, and don't count in the badge.
- **Updates in one place** — When apps have new versions, Apps shows "N updates available": review each one with what it changes, update them one by one or all at once. Tapping an app's **Update** badge opens its settings with the update at the top. With nothing pending, Apps → Updates says everything is up to date.
- **Pomodoso's apps show on Today** — Every app we publish suggests its Today card, and an update that starts suggesting it turns it on once.

## v1.4.0

### Apps

- **New Apps tab** — Small tools that live inside Pomodoso, each one a single YAML file: a quit-smoking tracker, a year in pixels, a reading list, a bookshelf… Install one from **Apps → Add an app** by choosing the file or pasting it. Before installing you see what it adds, its settings, and whether to show it on Today.
- **Each app has its own settings** — Change its values, edit the states and colors of lists that allow it (Year in Pixels), and turn Today on or off.
- **Apps on Today** — Apps that offer it get a small card in a new Apps section of Today: tap + on a counter, pick today's state, or glance at a number. Tap the card to open the app. Turn it on when installing or from the app's settings.
- **Apps can ask a quick question** — After a pomodoro, during the break, one app may ask something like "Did you smoke during this break?" (one question per break, taking turns between apps). Apps that track your days ask about yesterday the next morning. Every question can be dismissed.
- **App lines in your reports** — Apps can add a line to the daily or weekly report, like "Cigarettes: 61 this week (−12% vs last week)".
- **Browse apps** — Apps → Add an app opens a directory of published apps: search by name and install one in two taps. Choosing a file or pasting it is still there, under From a file.
- **Install from the web** — On pomodoso.com/apps and in your dashboard, Install in Pomodoso opens the app's install preview here; you confirm in the extension.
- **App updates** — Apps installed from the directory show **Update** when a new version is out. Small changes can apply on their own (turn it on in the app's settings); a version that changes how your entries are stored always asks first and says what it will do. An app taken down from the directory keeps working, without updates, and says so in its settings.
- **Make an app yours** — Add a newer file of an app you already have (with a higher version) and it updates in place: you see what changes, and your entries stay.
- **Export and restore an app with its data** — One file per app, from the app's settings. Restore it from Add an app, here or on another browser.
- **Signed out, apps are read-only** — You still see your apps and their numbers, with a banner to sign in.

## v1.3.12 (In progress)


## v1.3.11

### Habits

- **A paused challenge locks its habit until you answer it** — While a run waits on a missed day, the habit can't be ticked in Today or in the Habits tab (the Habits tab now flags it too). Answer with **Keep going** or **Start over** and it unlocks.

### Tasks

- **Your own task statuses** — Settings → Task statuses lets you hide the defaults you don't use and add your own. Each one behaves like the default it maps to: "In review" mapped to In progress counts as work in progress everywhere. Syncs across devices.

## v1.3.10

### Habits

- **A paused challenge says so on the habit itself** — A run waiting on a missed day can't finish until you answer it, and the only place that showed was the challenge card — which you can unpin from Today. The habit's own row in Today now flags it, and carries **Keep going** / **Start over** when the card isn't on screen. Ticking the habit still works while a run is paused: that's your streak and your reports, and an unanswered challenge has no business breaking them.


## v1.3.9

### Habits

- **A broken challenge can be answered from Today** — When a run needed a decision, Today showed the card and the missed day but no way to act on it: you had to remember to go to the Habits tab. **Keep going** and **Start over** are now on Today's card too, in a lighter version that still says what spending a skip costs.


## v1.3.8

### Habits

- **Fix: a challenge no longer restarts itself every day** — A 21-day challenge created in the app stayed on "Day 1 of 21" no matter how many days you completed. The run never recorded the day it began, so each morning it assumed it had started that morning. Challenges that existed before 1.3.7 were unaffected, which is why this got through. Runs already under way keep their progress.
- **Challenges say how long they'll actually take** — On a habit scheduled Monday to Friday, "21 days" means 21 weekdays — four weeks and a day, not three weeks. The challenge always counted the days you're scheduled, but nothing said so. The habit form and the progress card now show the date the run is expected to finish, and it moves when you spend a skip.
- **Fix: changing a habit's schedule no longer breaks its challenge** — Progress is measured against the days a habit is scheduled, so switching a running challenge from weekdays to every day turned every past weekend into a missed day and broke the run on the spot. Changing the schedule now starts a new run instead, and says so before you save.
- **Fix: an end date can't make a challenge impossible** — Setting an end date before the challenge could finish closed the habit while the run kept counting days you could no longer tick. The form now flags it and won't save until it's resolved.


## v1.3.7

### Habits

- **New: achievements for completed 21-day challenges** — Finishing a 21-day challenge without spending a skip earns a medal, with a count on it like GitHub's. It levels up as you collect them: Bronze at 1, Silver at 3, Gold at 5, Platinum at 10. Earned medals sync, so they follow you to every device.
- **Challenges remember the run, not just the streak** — Missing a day used to wipe a challenge back to "Day 0 of 21" with no warning, and completing one was never recorded: finish 21 days, take a rest day, and the app quietly took the trophy back. A challenge now tracks the run itself, so a missed day asks whether you want to keep going (costs one of a few skips, and gives up the achievement) or start over, and a finished challenge stays finished — with **Go again** or **Keep as habit** when you're done with it.
- **Challenges and medals on the web dashboard** — The dashboard shows where each challenge run stands and the medals you've earned, on both Today and Habits. Reading only, on purpose: a run is decided where you live the habit, so a stray click on a dashboard can't end three weeks of work. A run that's waiting on a decision says so and points you to where to make it.


## v1.3.6

### Tasks

- **New: Today sorts itself as work moves** — Marking a task done or cancelled drops it to the bottom of its section; marking it in progress lifts it to the top. Delayed and to-do stay exactly where you dragged them. Priorities and Today's tasks each sort on their own, so finishing a priority never pushes it out of Priorities. On by default, with an On/Off switch in Settings → General for anyone who'd rather keep a purely manual order.
- **Fix: "Use template" no longer starts you on an empty screen** — The sample tasks were created, then the workspace migration moved them to their real workspace while the app kept pointing at the old placeholder one, so Today and the Backlog both rendered empty and only the habits showed up. A new install now opens on "All workspaces", which shows your data wherever it lives.
- **Fix: tasks and habits can actually be reordered in the popup** — Every drag cancelled itself a few pixels in. Chrome's extension popup emits phantom window `resize` events (the window never actually changes size), and the drag library treats a resize as "cancel the drag". The popup now ignores those for the duration of a drag. This only ever affected the real popup, which is why it survived testing everywhere else.
- **Fix: reordering now works when the browser is zoomed in** — Above 100% zoom a row would lift and follow the cursor but nothing would shift and the drop was silently discarded, so tasks and habits simply could not be reordered. Drop targets are now matched by proximity rather than requiring exact rectangle overlap, and re-measured during the drag.
- **Fix: dragging a task no longer just selects its text** — Rows are mostly text and the drag sensor doesn't suppress the browser's default, so pressing and dragging started a text selection instead of picking the row up.
- **Reorder tasks by dragging, everywhere** — Today's priorities, Today's tasks and the Backlog all reorder by drag: pick a row up anywhere on it. Dragging a task into Priorities respects the limit set in Settings instead of a hardcoded three. Works per workspace and under "All workspaces", and the Backlog order syncs across devices.

### Habits

- **Challenges grouped, in English, and optional on Today** — The 21-day challenge cards were the last Spanish copy left in the app. They now sit under their own "Challenges" heading instead of floating above the habit list unlabelled, mark themselves complete when the run finishes, and can be pinned to Today the same way habits and the schedule already could. They show up on the web dashboard too, on both Today and Habits.
- **Reorder habits by dragging** — Habits can be reordered from both the Habits tab and Today. The order is user-global (like habits themselves) and syncs across devices; reordering from Today, which shows only what's scheduled, leaves the rest of the list untouched.
- **Fix: the habits "Show in Today" pin now sticks** — It was unpersisted state, so it silently reset to on every time the popup was reopened.


## v1.3.5

### Reports

- **New: daily, weekly and monthly report** — A Report view that totals your pomodoros, focus time, tasks completed and meetings for today, this week or this month, broken down by project and by ticket. Copy it out as Markdown (tables) or as Slack (bullets, because Slack's composer renders no table) to paste straight into a standup.

### Habits

- **21-day challenges and real streaks** — Habits can run as a fixed-length challenge, and the streak shown is now computed from your actual logged history rather than a stored counter that drifted.
- **Fix: clearing a challenge length now syncs** — Removing the challenge length on one device left it set on every other one. The field was only sent when it had a value, so "no value" never travelled.

### Sync

- **Fix: signing into a different account no longer skips your data** — The pull cursor that tracks "what have I already downloaded" wasn't tied to the account or the server that issued it, so switching accounts left the new one only receiving rows edited after the previous account's last sync. Everything older stayed invisible, with sync reporting success throughout. The cursor is now scoped, and every device does one full pull on upgrade to repair itself.
- **Ask before merging a device's data into an account** — Signing in on a device that already had tasks and habits on it merged the two silently. You're now asked once per account whether to combine them or keep only what's in your account, so a shared or test device can't quietly push its contents into a real one.
- **Fix: clearing a task's description or links now reaches your other devices** — Emptying a field was indistinguishable from "this device doesn't have that field", so the clear never propagated and the old text came back on the next sync.
- **Fix: signing in with Google no longer dies mid-flow** — The popup closing during the OAuth round trip cancelled the sign-in. Duplicate habits created by earlier failed attempts are merged on upgrade.

### Account

- **Backups no longer carry sync state** — Importing a backup could hand a device another device's identity and its "already synced" markers, which made imported projects silently disappear. Backups now leave that state out.


## v1.3.4

### Extension

- **Fix: missed recurring occurrences now carry over** — A "carry over if missed" recurring task only reappeared if the app was opened on the exact occurrence day; otherwise the occurrence was silently lost (e.g. a monthly task on the 1st never showed on the 2nd). Materialization now surfaces the most recent past occurrence for carry-over tasks, and completion is keyed to the occurrence date so late-completed tasks don't re-appear.


## v1.3.0

### Web

- **Privacy policy: Google data-sharing disclosure** — Added a dedicated "How we share and disclose Google user data" section to the privacy page, explicitly naming who does (Railway, as sub-processor, only for synced calendar-derived meeting records) and doesn't (Google Analytics/Sentry/Crisp, ad networks, data brokers) receive Google user data, plus legal/business-transfer/no-AI-training clauses — required for Google OAuth verification.

## v1.2.0

### Calendar

- **Selected calendars are highlighted** — In Settings → Calendar, synced calendars now get a tinted background and bold label (not just a far-right `✓`), so the selection state is obvious even with long calendar names or URLs.

### Extension

- **"Open web app" lands on the dashboard** — The menu's "Open web app" and the footer's "Open app" links now open `/dashboard` directly instead of the landing page.
- **No "Buy me a coffee" for paid users** — The Ko-fi tip jar in the popup footer is hidden for users on a paid plan (gated on `entitlements.features.sync`).
- **Fix: recurring task stuck on "Done"** — Marking a recurring task Done in the detail view left the Status visibly stuck on Done even though the task is only completed-for-today and resets to todo. The reset now reaches the open detail (`markRecurringDoneToday` clears the status) and the detail's local status stays in sync with the task.
- **Search & filters on the Backlog** — The Tasks → Backlog now has a search box (title/ticket) plus status chips and a project filter, mirroring the History view. A "Clear filters" shortcut appears when any filter is active.
- **Support link** — A new "Support" entry in the popup menu opens `pomodoso.com/support` in a new tab, which auto-launches the Crisp chat (identifying the user when signed in).
- **Sign-up link goes to sign-up (not sign-in)** — The Account screen's "create account" link pointed at `/login` (the sign-in form). It now deep-links to `/login?mode=signup` and is a prominent "Create a free account" button instead of faint footer text.
- **Recurring tasks: carry over if missed** — New per-task toggle in the recurrence editor (default **on**). When on, a recurring task that wasn't done stays in Today until you complete or cancel it (one instance, no stacking — it's the same task object) instead of disappearing at the day rollover. Turn it off to keep the old "gone next day, back on the next scheduled occurrence" behavior. Stored as `carryOver` on `RecurrenceRule` (absent = carry over).
- **Recurring tasks: repeat every N** — Recurrence now supports an interval (`Every [N] days/weeks/months/years`), so biweekly ("every 2 weeks"), "day 1 every 2 months", etc. are possible. New optional `interval` on `RecurrenceRule` (default 1, travels in `task.extra`); occurrence math (`shouldOccurOn`/`shouldBeInTodayNow`) counts periods from the start date, and labels read "Every 2 weeks on …". Shown on the web Tasks page too.
- **One-click detection rule for the current page** — A `◎` button next to the header `+` (shown only on a real http(s) page that **no existing rule already matches**) opens a small picker offering two ready-made patterns — **Whole site** (`example.com`) or **This section** (`example.com/<first-path>`) — and adding either creates a custom detection rule in one click, no regex typing.
- **Fix: priorities cap counted completed/orphaned tasks** — The global priorities limit counted every id in the priority orders, including completed (done/cancelled) and deleted/orphaned tasks left in the order. That filled the cap and blocked adding new priorities even when fewer than the max were actually shown. The cap now only counts existing, still-open tasks.
- **Removed Microsoft sign-in** — Dropped the "Continue with Microsoft" (Azure) option from the extension and web login; Google + email remain. Keeps auth setup simple (no Azure app registration to maintain).
- **Fix: periodic logout (refresh-token race)** — The popup and service worker each ran their own Supabase auto-refresh timer; refreshing the same account from two contexts rotated the refresh token against each other and tripped Supabase's reuse detection, signing the user out every so often. The extension now disables background auto-refresh and lets only the service worker refresh explicitly (on its periodic alarm); `ensureFreshSession` also adopts the freshest stored session before refreshing and recovers from a concurrent-rotation error instead of logging out.

### Web

- **New Tasks page** — A "Tasks" entry in the sidebar (`/dashboard/tasks`) shows the workspace's **Recurring** tasks (with their schedule) and **Backlog**, read-only. **Done** tasks live behind a "Show done" toggle that fetches them from the backend on demand (not on page load). New `GET /tasks` backend endpoint (reuses the existing task/order queries; returns `backlog`/`recurring`/`done`).
- **Recurring tasks on the dashboard** — Today's tasks now show recurring tasks (marked with a ↺ icon) grouped at the end behind a divider, and — crucially — recurring tasks **completed today** now appear there too. Before, completing a recurring task removed it from the Today order and it vanished from the web entirely; the `/today` API now surfaces them via `extra.completedDates` with `recurring`/`done_today` flags.
- **`/support` page** — New route that auto-opens the Crisp support chat (and identifies the signed-in user); it's the target for the extension's Support link. Falls back to a `support@pomodoso.com` mailto if the chat can't load.
- **Clear sign-up path on the landing** — The landing header now has a visible **Sign up** button (→ `/login?mode=signup`, opens the create-account form directly) next to Sign in, the `/login` toggle to create an account is more prominent ("Create an account", accent), and the logged-out pricing CTAs (Get Pro / Get Lifetime) route through sign-up then billing. Previously the only paths were "Sign in" and "Add to Chrome", so new users couldn't obviously create a web account.
- **`?mode=signup` on /login** — The login page now opens directly on the Create-account form when linked with `?mode=signup` (used by the extension's sign-up button).
- **Signup confirmation link uses the right origin** — `signUpWithEmail` now passes `emailRedirectTo` (`<origin>/dashboard`), so the confirmation email lands on the current environment instead of falling back to the Supabase Site URL (which pointed at `localhost:3000`). NOTE: the redirect URL must be in Supabase Auth → URL Configuration → Redirect URLs, and the "Supabase Auth" sender name/address is a dashboard SMTP setting (configure custom SMTP, e.g. Resend, to brand it).

### Habits

- **"This week" cells fade by completion** — Each day in the Habits "This week" strip is now shaded by how many habits were met that day (a light green tint for one, deepening to solid green when all are done) instead of a flat partial/full color.
- **Closed habits hidden from the list** — Habits past their end date drop out of the Habits list and progress count, and live behind a "Show closed (N)" link, shown dimmed with a `Closed · DD/MM` badge (edit/delete only).
- **History respects end date & schedule** — History no longer marks habits as missed after their end date or on off-schedule weekdays, and now lists every active habit per day (counters at 0 show as missed) so newly created habits appear.
- **Habits track a creation date** — New `createdAt` on habits (syncs via `habit.extra`; backfilled for existing habits from their first log) so History never fabricates missed days before a habit existed.

## v1.1.1

### Auth

- **Magic-link / passwordless login** — Web gets an "Email me a magic link" option (clickable link → signs in and lands on the dashboard). The extension gets an "Email me a sign-in code" option (6-digit OTP entered in the popup), since a magic *link* can't return the session to an MV3 popup. Google and Microsoft OAuth were already wired in both surfaces; magic link is the new piece. New `@pomodoso/api` helpers: `sendMagicLink`, `sendEmailOtp`, `verifyEmailOtp`.

### Integrations (web + backend)

- **Crisp support chat** — Loaded on the web (landing + dashboard), identifying the signed-in user by email/name. Set `VITE_CRISP_WEBSITE_ID`.
- **Sentry error reporting** — Web (`@sentry/react`, `VITE_SENTRY_DSN`) and backend (`sentry` crate, `SENTRY_DSN`). Both no-op when the DSN is unset.
- **Analytics** — Google Analytics 4 (`VITE_GA_ID`) via `index.html`, plus Vercel Web Analytics (`@vercel/analytics`). All on the web app.
- **Error capture wiring** — Backend forwards `tracing::error!`/`warn!` to Sentry (sentry-tracing layer); web forwards uncaught errors, promise rejections, and `console.error(...)` to Sentry.
- **Privacy/GDPR updated** — Legal pages now list the new sub-processors (Crisp, Sentry, Google Analytics, Vercel) and note analytics cookies; clarified the extension itself ships no analytics/crash/ads SDK.

## v1.1.0

### Sync

- **Detection rules now sync** — Task-detection rules (presets + custom) now travel through sync as their own user-scoped entity (`detection_rule`). Presets share a stable id (`r-linear`, `r-github`, `r-arxiv`) so they converge across installs instead of duplicating. Previously they only lived in each device's IndexedDB. Requires backend migration `009`.
- **Fix: fields dropped by sync** — `project.endDate` and habit `unit`/`unitAmount` weren't syncing, so on a second device projects lost their date and counter habits lost their unit. Now `end_date` travels on `project` and habit extras in `habit.extra` (JSONB), like `task.extra`.

- **Robust import / self-healing** — On import (or when updating the extension via Dexie migration v11) the data is sanitized so it can't break sync: habits with a non-UUID id (e.g. `h2`) get a fresh UUID and their history is remapped; orphan history (pointing at a missing habit) is dropped; habits lose their workspace (they're user-global now); and projects with a dangling `workspaceId` (`'default'` or a workspace not in the backup) are set to `null` so sync re-homes them instead of orphaning them. Verified against a real prod dump: 21 habits / 41 logs / 107 tasks / 14 projects all 100% accepted by the backend.
- **Fix: imports didn't reach other devices** — On import, rows kept their original (old) `updatedAt`. They were pushed to the server with that old date, so a second extension's incremental pull (`updated_at > since`) skipped them — which is why imported habits didn't show on the other extension but a freshly created one (with `updatedAt = now`) did. Import now re-stamps `updatedAt = now()` on every restored row: it propagates to all devices and, via LWW, the restore wins on the server.

- **User-global habits** — Habits are no longer tied to a workspace (they're personal, but the model scoped them per workspace, so they scattered: different habits landed in different workspaces and some wouldn't sync if they fell into one the server didn't accept). Now `habit`/`habit_log` are user-scoped (like settings and detection rules): they show in every workspace and the "All" view, and converge into a single global list across devices. Backend migration `010`; Dexie migration v11 re-pushes all local habits (unsticking ones marked "synced" but never accepted by the server) and drops their workspace. Tasks and projects stay per-workspace.
- **Fix (root cause): colliding habit_log ids → only 1 day per habit synced** — The log id generator derived the UUID from the habit alone (it truncated the date), so EVERY day of a habit shared one id. Locally it's harmless (the key is `[habitId+date]`), but on the server `habit_log.id` is the PRIMARY KEY: the first day inserted and the rest collided on the PK → rejected. That's why "Parallel Bar Dips" (a new habit with a single log) synced and the others didn't. The id is now computed per `(habit, date)` (unique per day), the push always recomputes it (self-healing), and Dexie migration **v13** regenerates existing ids + forces a re-push and full pull. Verified against a real export: 43 logs → 43 unique ids, 0 collisions.
- **Fix: today's habit counts didn't converge** — Habit definitions already synced, but today's value (e.g. Water 1, Pull-ups 2) didn't reach the other devices: v11 cleared `syncedAt` (re-push) but not the pull cursor, so a device that had already pulled never received logs re-pushed with an old `updatedAt` (which is why one device showed the real value and another showed 0). Dexie migration **v12**: clears `sync_last_pull` to force a full pull on each device (receiving all the server's logs) and re-pushes local ones; LWW (the latest real edit) resolves conflicts.

### Web

- **Meetings on the dashboard** — Today's calendar meetings now show on the web (time, title, duration, and "logged Xm" when time was tracked). Meetings became a synced, workspace-scoped entity (backend migration `011`), so they also converge across devices.
- **Tasks shown with Today** — Priorities and other tasks are now one "Today's tasks" card (priorities on top, a divider, then the rest) instead of two separate cards.
- **Workspace badge per task** — In the "All workspaces" view, each task shows a small badge with the workspace it belongs to (hidden in single-workspace views).
- **Counter habits: correct quantity** — The web drew one dot per unit of the goal (`target_count`), so a habit with goal 20 showed 20 dots. It now shows `value/goal` (+ unit) like the extension. `/today` returns `unit`/`unit_amount` (from `habit.extra`).

### Extension

- **Meetings sync** — Calendar meetings (previously local-only) now sync like tasks/projects, including logged time, and round-trip through import/export.
- **"Other tasks" → "Today's tasks"** — Clearer section label in the Today view (pairs with "Today's priorities").
- **Clear local data (after logout)** — The signed-out Account screen now has a "Clear local data" button (with a confirm step) that wipes everything stored in this browser — tasks, habits, projects, settings — and reloads. Synced data on the account is untouched; signing back in restores it. Handy when switching accounts or on a shared browser.
- **Persistent session (no more logout)** — The Supabase client now uses a storage adapter over `chrome.storage.local` (instead of `localStorage`, which doesn't exist in the MV3 service worker), with `onAuthStateChange` mirroring the session to IndexedDB and proactive token refresh from the service worker (on each alarm, before it expires). The extension stops logging itself out after a while.
- **Habits: time unit, unit selector and end date** — The unit field goes from a freeform input to a **select** (None / common units / **Time (min:seg)** / Custom). Time habits store goal and value in seconds and render as `mm:ss` (with a configurable +/- step); they look the same in the extension and web. New **end date** field (optional, with an "End today" button): after that date the habit stops appearing in Today but the history is kept. Everything travels via `habit.extra` (no migration). Renaming a habit keeps its history (referenced by id) and shows it under the new name.
- **Fix: turning a habit field off now syncs** — Switching a habit from time to counter, or removing its unit/end date, didn't propagate: the local save did a shallow merge (kept the stale key) and the sync apply fell back to the previous value. Now the edit replaces the whole row (`put`) and the apply rebuilds the habit purely from the incoming payload, so "field absent = cleared" reaches the other devices. Also covers `unit`/`unitAmount`/`goal`.
- **Onboarding: template, empty, sync or import** — On a first install without a session, the welcome screen offers **Use template** (seeds sample tasks/habits + preset detection rules) or **Start empty** (clean slate, just the default workspace), plus, for existing Pomodoso users, **Sign in to sync** (opens login and pulls their data) and **Import backup** (restores a .json straight from the welcome screen). Signed-in users skip the choice: their data arrives via sync. The screen's logo is now the brand mark (the extension icon), not the 🍅 emoji.
- **Fix: template tasks didn't sync** — "Use template" seeded its tasks and task order under the literal `'default'` workspace, but by then the default workspace had already been migrated to a real UUID (and `'default'` deleted), so the seeded tasks/order were orphaned and never reached the server (the task order's non-UUID id was skipped on push). The template now seeds into the real active workspace, sample habits are user-global (no workspace), and the startup migration also re-homes any stray `'default'`-scoped rows from older seeds so they sync.

### Emails

- **Generic welcome copy** — The welcome email is no longer dev-specific (dropped the "Linear & GitHub tickets" framing). It now speaks to the generic pillars: tasks & priorities, the pomodoro timer, habits, and calendar/meetings. Personalization (first name) and CTA unchanged.
- **Brand logo** — The email header uses the Pomodoso brand mark (hosted PNG) instead of the 🍅 emoji.
- **Fix: sender domain (Resend 403)** — Emails were sent from `hello@pomodoso.com`, an unverified Resend domain → `403 domain is not verified` (welcome/payment emails silently failed; checkout itself was unaffected). For now we send from the already-verified `otpilot.app` (`Pomodoso <noreply@otpilot.app>`), via `RESEND_FROM_EMAIL`. Switch back to a `@pomodoso.com` sender once that domain is verified in Resend.

### Billing

- **Fix: checkout card-only (Stripe Link `link_pay_token` error)** — Stripe's hosted Checkout + Link was throwing `Received unknown parameter: link_pay_token` on the latest API version, which could block the Pay button. The checkout session now requests `payment_method_types=[card]` (card wallets like Apple/Google Pay still work), disabling Link until Stripe fixes it. Subscription provisioning was never affected.

### Tooling

- **Dev-default builds + `zip` for prod** — Every extension build now defaults to development mode (`.env.development` → `localhost:8080`, dev Supabase), so you can't accidentally load a prod-pointing build locally. A new `pnpm --filter extension zip` produces the Web Store zip from `.env.production` and then restores the dev build (`dist/` always ends on dev). Added a project README documenting local setup and this flow.

### Backend

- **Migration `009_detection_rules_and_extra`** — New `detection_rule` table (TEXT id, user-scoped), `project.end_date` column and `habit.extra` (JSONB) column.
- **Migration `010_habits_user_global`** — `user_id` added to `habit` and `habit_log` (backfilled from the workspace owner); `workspace_id` made nullable (kept for back-compat, no longer used for scoping).
- **Migration `011_meetings`** — New `meeting` table (workspace-scoped, synced like task/project); `/today` returns today's meetings and tasks now carry their workspace name/color.


## v1.0.0 (2026-06-11)

### Sync v2 (extensión + backend)

- **Sync global por usuario** — El sync ya no está atado al workspace activo: push y pull cubren todos los workspaces de la cuenta (incluida la vista "All", que antes desactivaba el sync por completo). Cada entidad viaja con su propio `workspace_id`; el backend valida membresía por entidad.
- **Sync en background** — El push ya no muere al cerrar el popup: cada cambio le avisa al service worker, que sincroniza ~2.5s después aunque el popup esté cerrado. Un alarm cada 1 minuto hace pull periódico, así los cambios de otro dispositivo llegan solos (y la UI abierta se actualiza en vivo vía Dexie liveQuery).
- **Pomodoros y work log en la web** — Los time logs de las tareas se sincronizan como `pomodoro_session`; el dashboard web ahora muestra Work log, Today's time, stats de la semana y el timer activo (beacon `active_timer`, con auto-expiración cuando el pomo vence).
- **Today/Priorities sincronizados** — La membresía y orden de las listas (`task_order`) viaja por sync; la web filtra Today igual que la extensión en vez de mostrar todo el backlog.
- **Identidad de workspace = nombre** — Workspaces con el mismo nombre (creados por otra instalación o un import) convergen en cada sync: gana el UUID menor, las tareas/proyectos/hábitos/meetings/órdenes y la config de calendario migran al canónico y el duplicado se elimina. Renombrar mantiene el UUID. Funciona retroactivamente con duplicados existentes.
- **Campos ricos del task sincronizan** — description, links, notas múltiples, recurrencia, completedDates y preferredMode viajan en `task.extra` (JSONB) y hacen round-trip entre extensiones.
- **`ticket_id` como texto** — La DB guardaba UUID y los IDs reales son strings tipo `INT-455`; ahora es TEXT y no se pierde.
- **Timer remoto visible** — Si hay un pomodoro corriendo en otro dispositivo, el popup muestra un banner con la tarea y el tiempo restante.
- **Dispositivos** — Cada instalación se registra con un UUID propio (tipo, browser, versión, last seen/last sync) y se lista en la web en Plan & devices.
- **Estados de sync no alarmantes** — "Sync error — backend offline?" → "Sync paused — will retry automatically"; nuevo estado **Offline** (gris) cuando no hay internet, con reintento automático al volver la conexión.

### Extension

- **Reglas de detección conectadas** — Las reglas de Settings ahora funcionan: las custom (y presets sin content script como Jira/Notion) matchean la URL del tab — el capture group 1 del regex es el ID del ticket y el título del tab el título. Los toggles de Linear/GitHub/arXiv ahora silencian de verdad su detección nativa.
- **Fix: Linear no detectaba keys con dígitos** — `DP1-3584` no matcheaba (el regex solo aceptaba letras en la key del equipo). Ahora soporta keys alfanuméricas.
- **Export/Import arreglado** — El backup ya no incluye estado de sync (`sync_last_pull`, `syncedAt`, `device_id`): al importar, todo se re-pushea y se hace pull completo — los proyectos asociados a tasks ya no se pierden. La config de Google Calendar se exporta/importa y sobrevive los merges de workspace. Importar sobre un workspace existente lo fusiona en vez de duplicarlo.
- **Recuperar contraseña** — Link "Forgot password?" en el login (extensión y web) que manda el mail de reset; nueva página `/reset-password` en la web para definir la nueva.
- **Sin datos de ejemplo duplicados** — Una segunda instalación con sesión iniciada ya no crea las tareas/hábitos de muestra; espera los datos del sync.

### Web

- **Vista "All workspaces"** en el dashboard, igual que en la extensión.
- **Generate report** — Reporte diario en markdown (tareas, work log por proyecto, hábitos, stats) con copiar/descargar.
- **Plan & devices** — Billing rediseñado con el layout del dashboard (sidebar compartido) + lista de dispositivos de la cuenta.
- Empty state claro cuando todavía no hay datos sincronizados; ticket pills en work log y focus banner; íconos de navegadores en la landing.

---

## v0.0.6 (2026-06-02)

### Extension

- **Recurring tasks** — Any task can now repeat on a schedule. Open the task detail and use the new **Repeat** field to set a frequency (daily, weekly, monthly, or yearly), specific days/time, and optional start/end dates. Recurring tasks live in a dedicated **Recurring** section inside the Tasks tab (separate from the backlog) and appear automatically in Today when their scheduled time arrives. Completing a recurring task marks it done for that day only — it resets to `todo` and reappears the next scheduled day. Notes, time logs, and all other task data are shared across every occurrence (it's always the same task object, not a new one per day). A `↺` icon marks recurring tasks in Today.

---

## v0.0.5 (2026-06-01)

### Extension

- **Fix: tab activo se resetea al volver de una tarea** — Al abrir el detalle de una tarea desde Habits, Tasks o Schedule y volver, la vista siempre regresaba a Today. El estado `activeTab` ahora vive en `App` en vez de dentro de `HomeState`, por lo que sobrevive el desmontaje del componente durante la navegación.

- **Welcome screen & sample data** — New users now see a welcome screen on first install that previews the pre-seeded sample habits (Drink Water, Read, Exercise) and tasks (Set up workspace, First pomodoro, Connect Calendar, Customize habits, Explore backlog). Dismissing the screen marks the user as onboarded and the sample data is already in place — no extra step needed.

- **WeekStrip now uses real habit data** — The 7-day completion grid in the Habits tab previously showed hardcoded placeholder data. It now queries actual `habitHistory` records from the local DB and computes per-day completions for the current week based on each habit's goal. Future days are faded out. Respects the "Week starts on" setting configured in Settings → General.

- **Calendar connect UI improved** — The "not connected" state in Settings → Calendar now shows a structured layout with a short description, a bulleted benefit list ("Meetings appear in the Schedule tab", "Choose which calendars to sync", "Log time per meeting with one click"), and a prominent connect button. Previously it was a plain text paragraph.

- **Fix: `weekStart is not defined` crash** — `HabitsContent` and `TodayHabits` were referencing `weekStart` and `timezone` without having them in scope, crashing the Habits tab on every open. Fixed by propagating the settings as props through both components.

- **Fix: drag entre secciones no funciona en workspace "All"** — En la vista All, arrastrar una tarea de Other Tasks a Priorities (o viceversa) no tenía efecto. El problema era que `reorderToday` solo actualizaba la clave de ordering `'all'`, pero la pertenencia a cada sección vive en los órdenes individuales de cada workspace. Ahora detecta los IDs que cambiaron de sección y actualiza el workspace order correspondiente.

---

## v0.0.4 (2026-06-01)

### Extension

- **Habits filter by configured days** — Habits in the Today tab now only appear on the days they're configured for. Previously all habits were shown every day regardless of their schedule.

- **Week start and work days settings** — New options in Settings → General: choose whether the week starts on Monday or Sunday, and configure which days are work days (default Mon–Fri). The week start is used to compute "this week" in task and habit history — previously hardcoded to the last 7 days. Work days are stored for future use in history filtering.

- **Multi-note system** — Task notes are now a list of individual entries instead of a single text field. Each note is timestamped automatically (`Jun 1 · 2:30 PM`), editable inline, and deletable. Notes start collapsed showing a preview of the first line; clicking expands them. New notes open expanded and focused. Existing tasks with a legacy `notes` field are migrated automatically on first open.

---

## v0.0.3 (2026-06-01)

### Extension

- **Import / Export de datos** — Nueva sección "Data" en Settings. Export descarga un JSON (`pomodoso-YYYY-MM-DD.json`) con todas las tablas: tasks, projects, workspaces, habits, habit history, meetings, task orders, detection rules y settings. Import restaura ese archivo reemplazando toda la DB — muestra un warning de confirmación antes de proceder y recarga la extensión al terminar. Útil para mover datos entre instancias (prod ↔ dev) o como backup. Las conexiones OAuth de Google Calendar no se transfieren entre perfiles de Chrome, pero los registros de meetings sí.

---

## v0.0.2 (2026-06-01)

### Extension

- **Compact task cards with tooltips** — Task cards now show only the title and a workspace color dot, reducing card height from ~60px to ~36px. Hovering reveals a tooltip (above the card, using `position: fixed` to escape the scroll container) with status badge, ticket ID, time logged, pomodoro count, link count, follow-up indicator, project, and workspace. Pomodoro count is calculated as `round(totalPomoSeconds / focusSeconds)` rather than counting log entries.

- **WIP / Delayed status indicator** — Tasks with "In Progress" or "Delayed" status now show a colored border on the status checkbox (yellow for WIP, purple for Delayed), matching the existing green fill for Done.

- **Linked tasks banner** — When the current tab URL matches a link saved on one or more tasks, a "Linked task(s)" banner appears above the task list. Each task is listed as a clickable row that opens the task detail directly. The banner is suppressed if all linked tasks are already in Today.

- **Detection banner in view mode** — The "On this page" detection banner now correctly shows in view mode when visiting a known ticket page (Linear, GitHub, Sentry, arXiv) that is already linked to one or more tasks. Supports multiple linked tasks — each listed as a clickable row with its status and a ↩ follow-up button. Previously the banner was always suppressed when a matching task existed.

- **Linked tasks hidden when already in Today** — Neither the detection banner nor the linked tasks banner appear for tasks already visible in Today's list.

- **Task ID now saves on blur** — Editing the Task ID field in the task detail view now persists on blur. Previously changes were lost on navigation.

- **Workspace change moves task order** — Changing a task's workspace now moves it from the old workspace's Today/Priority order to the new one. Previously the task appeared in both workspaces simultaneously.

- **Duplicate time log entries fixed** — Clicking ✓ Done during an active pomodoro was creating two identical log entries. Fixed by clearing the `pendingSegment` the background creates on detach immediately after the popup writes its own entry.

- **Pomodoro count not persisting across sessions** — Fixed a bug where the daily pomodoro counter reset to 0 after each completed session. The `pomosDate` field was not being carried over when transitioning between timer states, causing the date check to always reset the counter.

- **arXiv detection** — Papers on arxiv.org are now automatically detected. Opening the popup on any `arxiv.org/abs/*` page surfaces the paper title and ID with a one-click option to add it to the backlog or link it to an existing task.

- **Detection banner no longer repeats for known tickets** — Once a ticket or paper is added to the backlog or linked to a task, the detection banner no longer appears on subsequent visits to that page. The banner is now a discovery tool for new items only.

- **Persistent dismiss** — Dismissing a detection banner now survives popup close/reopen within the same browser session. Previously, the banner would reappear every time the popup was opened on the same page.

- **Detection banner visible during active pomodoro** — The detection banner is now shown even when a pomodoro is running, so tickets can be added to the backlog or linked to tasks without interrupting the session.

- **"Complete pomo" button label** — Renamed from "Finish pomo" to "Complete pomo" for clarity.

- **Calendar not showing today's meetings** — Fixed three compounding bugs: (1) `timeMin`/`timeMax` were constructed without a timezone offset, so the API query covered the wrong UTC day for non-zero-offset timezones; (2) meetings soft-deleted by a previous bad sync were not being un-deleted when they reappeared in the API response; (3) Google OAuth credentials (`CLIENT_ID`/`CLIENT_SECRET`) were not being injected into the build because Vite was looking for `.env` files in `src/` instead of the project root — fixed by adding `envDir` to `vite.config.ts`.

---

## v0.0.1 (2026-05-30)

### Extension

- **Pomodoro Timer** — 25-minute focus sessions with configurable duration, short breaks (5m), long breaks (15m every 4 pomodoros), and automatic transitions. Badge shows remaining minutes in real time.

- **Break Controls** — Skip, snooze (+5m), or extend breaks from the popup. A 3-second warning appears before each break starts.

- **Stopwatch Mode** — Free-form time tracking for meetings or unplanned work, separate from the pomodoro cycle.

- **Task Management** — Create, prioritize, and track tasks with statuses (todo / in progress / done / delayed / cancelled). Supports a daily "Priorities" list (max 3) and a general backlog. Full drag-and-drop reordering between categories.

- **Task Time Logging** — Time is automatically logged per task during each pomodoro session. Manual log entries can also be added.

- **Task Links** — Attach URLs with labels to tasks (tickets, PRs, docs) directly from the task detail view.

- **Habit Tracking** — Boolean (done/not-done) and counter-based habits with custom icons and units. Completion is detected automatically when the daily goal is met. Includes a 7-day history grid.

- **Multiple Workspaces** — Organize tasks and habits into named, color-coded workspaces. An "All" view merges everything across workspaces.

- **Google Calendar Sync** — Connect a Google account and choose which calendars to sync. Today's meetings appear in the popup with tracking modes: off, always, or ask. Recurring event preferences are inherited from prior occurrences.

- **Automatic Ticket Detection** — Content scripts detect open issues and PRs on Linear, GitHub, and Sentry and surface a one-click "Start working on this" prompt in the popup.

- **Custom Detection Rules** — Add URL patterns to trigger task creation on any site. Preset rules for Linear, GitHub, Gmail, Notion, Jira, Figma, and ClickUp.

- **Text Selection Capture** — Selecting text on any page sends it to the popup for quick task creation.

- **Break Overlay** — A non-intrusive on-page overlay shows the break countdown and pomodoro count without requiring the popup to be open.

- **Sound Notifications** — Configurable audio alerts for pomodoro end, break start, break end, focus start, and task done. Per-event toggles and volume control.

- **Mini Window** — A floating compact timer appears 10 seconds before a pomodoro ends for quick awareness.

- **Settings** — Configure all timer durations, daily goal, sound preferences, timezone, max priorities, and workspace list from a dedicated settings panel.

- **Local Storage** — All data is stored in IndexedDB (Dexie.js) locally on the device. No account required.
