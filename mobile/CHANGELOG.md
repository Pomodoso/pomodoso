# Changelog

## v1.0.2 (In progress)

### Tasks

- **Faster lists** — Tap the circle to complete a task, hold it to pick a status, or swipe the row to complete or move it. Rows are cleaner and easier to read.
- **A clearer Tasks tab** — Open, Recurring and History, with a search that works by title, ticket or project.
- **One "When?"** — Pick Priority, Today, This week, a day or Backlog in one place, when adding a task or editing it. Dates everywhere are picked on a calendar instead of typed.
- **A shorter task screen** — Status, When, Project and Repeat in one list, with Done and Start focus always in reach. Delete moved to the ••• menu.

### Today

- **This week** — A new section for tasks you want in sight but not for a particular day. They stay until you finish them or move them out, and don't count toward your priorities.
- **A new Today** — Home is now Today: what's next, your progress and the next meeting are at the top, and a line with a bar shows how much of the list is done. Recurring tasks sit in the same list.
- **Focus and mini timer** — Starting a session opens it full screen; swipe it down and it stays above the tabs. Settings is now behind the gear.
- **Choose where a new task goes** — The new task sheet asks **When?**: Priority, Today, This week, a day or Backlog.

### Schedule

- **See any day** — A week strip shows past and future days, not just today. Your meetings load as you move between weeks.
- **Your notes are safe** — Refreshing the calendar never removes a meeting that has logged time, notes or a project.

### Apps

- **A clock for your apps** — Apps can put a ▶ on their entries, like reading time in Bookshelf. It runs on its own, apart from the Pomodoro. Needs an app that offers it, like the updated Bookshelf.
- **Connect an app to a habit** — In an app's settings, choose a habit: time from the app's clock, or something you mark as done, counts toward it. Off until you turn it on. Needs an app that offers it.
- **Update your apps** — Installed apps show when there's a new version and what it changes, and can apply small updates on their own.
- **Questions about earlier days** — Apps that track your days also ask about days you missed, up to a week back.

### Accessibility

- **VoiceOver and Voice Control** — Buttons, tasks, habits and timers have clear names and states.
- **Larger text** — Screens adapt to the largest text sizes.
- **Easier to read** — Stronger text contrast, and the opening animation respects Reduce Motion.

### Fixes

- **Settings reach your other devices** — Changing a setting on one device no longer gets lost or overwritten by another.
- **Restored settings stay** — Settings from a backup are kept after the next sync.
- **Calendar after merging workspaces** — When two workspaces with the same name merge, the calendar connection moves along, so meetings aren't imported twice.

## v1.0.1 (2026-12-24)

### Agents

- **Connect your coding agent** — Settings → Agents shows the pairing command and links to the setup guide. Run the command on your computer to connect Claude Code, Codex, or another MCP client.
- **See your agents' daily changes** — Settings → Agents shows how many of today's agent changes you've used, with a bar, and when they renew (your midnight). At the limit it says so, with the option to upgrade; on Pro it says Unlimited.

### Habits

- **Your day at a glance** — Habits opens with a Today card: how many are done, your streak of days with every habit done, and the week as circles that fill a slice per habit and turn into a green check when the day is complete.
- **Done moves down** — A habit you finish shows its tick for a moment, then moves under **Done (n)**, so what's left is on top. On Home, the habit section shows the week's circles and the streak, and folds Done away.
- **Challenges inside Habits** — On Home, challenges are a folding group under the habits, like Done. They start folded, and open by themselves when a run needs you to keep going or start over.

### Getting started

- **Welcome screen** — On first launch, choose to start with a few sample tasks and habits or a clean slate, or sign in / restore a backup if you already use Pomodoso. Choosing a clean slate keeps it clean: the samples don't come back.

### Apps

- **New Apps tab** — Browse the app directory and install apps: Quit smoking, Kanban, Bookshelf, Year in Pixels and more. Each opens with all its screens, forms, charts and boards, and its own settings. Signed out, apps open read-only.
- **Apps on Today** — Apps that offer it show a small card on Home: tap + on a counter, pick today's state, type the page you're on.
- **Reorder apps on Today** — Long-press an app's card, then move it with ‹ ›. The order is shared with the extension.
- **Put boards and cards in your own order** — In Kanban, long-press a board or a card, then move it with ↑ ↓; ‹ › still moves a card to another column. The order is shared with the extension.
- **Today keeps your order** — An app's list on Home, like Kanban's boards, shows them in the order you put them in the app.
- **Apps can ask a quick question** — During a break, one app may ask something like "Did you smoke during this break?"; apps that track your days ask about yesterday. Every question can be dismissed.
- **Apps sync** — With sync, your apps and their entries follow you between the phone and the extension.
- **Kanban offers only open boards** — When you pick a board for a card, closed boards aren't offered; a card already linked to one keeps the link. Needs the updated Kanban app.

### Meetings

- **New Schedule tab** — All of today's meetings, tracked or not. Choose which show on Home (today only or always), start one with the stopwatch, or log its time once it's over.
- **Meeting detail** — Notes and description with formatting, a project, time logged, and the notes of the last times a recurring meeting happened.

### Tasks

- **Long-press to move** — Long-press a task or a habit to start moving it, with that row already picked. No need to find the Reorder button first.
- **Schedule a task for a day** — In a task's detail, **Scheduled**: tomorrow, next Monday or any date. It waits in the backlog with its day shown and moves into Today on that day, or the next time you open the app if you didn't that day. Scheduling a later day takes it out of Today for now.
- **Formatted descriptions** — Bold, italic, lists and code in a task's description, with a preview.
- **Task order under All workspaces** — Each workspace keeps the order you set, here and in the extension.
- **Recurring tasks in their own list** — Tasks → **Recurring** manages your series. On Today, the day's occurrences show above your priorities, and the ones you finished or cancelled today stay listed, each with its own Undo.
- **New tasks go above finished ones** — A task added to Today lands before the first Done or Cancelled task, instead of at the bottom.
- **Cancelled looks cancelled** — A cancelled task shows a check in the cancellation color and a **Cancelled** label, so it no longer looks done.
- **New task sheet fits the screen** — With the keyboard open, the sheet stays below the status bar and above the keyboard, with large text too.
- **Task ID edits stick** — A sync arriving while you edit a task's ID no longer overwrites what you're typing.

### Account

- **First sign-in keeps your choice** — Signing in on a phone and choosing your cloud data no longer adds the phone's starter workspace to your account.

### Projects

- **Projects in Settings** — Settings → Projects lists your projects: edit, archive, unarchive or delete them, and create new ones (choosing the workspace under All workspaces). Archived projects are no longer offered when picking a project for a task.
- **Archived stays archived** — Editing a project on the phone used to un-archive it everywhere. The phone now keeps a project's end date, and picks up the ones already set on your other devices.

### Habits

- **No more "No streak yet"** — A habit without a streak just leaves it out; the 🔥 shows once there is one.
- **Archive habits** — From a habit's edit sheet, **Archive habit**: it leaves Home, the habit list and Challenges, and keeps its history. Habits lists them under **Archived**; open one to unarchive it.
- **Habits with a clock** — Choose *Timer* for a counter and the habit gets a ▶. A clock runs under the habit; at the goal you get a notification and the habit is done, and the clock keeps going. Stopping early keeps the time so far, and ▶ again adds more.
- **Time habits** — A counter can count time: set a daily goal like 15:00 and a +/− step, and it shows as minutes and seconds. Time habits made in the extension now read as time here too, instead of a bare number of seconds.
- **End date** — A habit can end on a day. After it, it leaves Today and the habit list (Habits → **Ended** keeps it, with its history). Habits ended in the extension now end here too.
- **Challenges count from the day they start** — A habit you turned into a challenge could count the days you did it before the challenge began (a Mon–Fri challenge started on Friday showed 3 days on Monday). Runs now start the day the challenge is turned on.
- **Paused challenges are locked** — A challenge waiting on a missed day can't be ticked until you keep going or start over, like in the extension.

### Data

- **Complete backups** — Exports now include meetings, achievements and apps, and leave out this device's own sync state, so restoring on another phone works cleanly and syncs what it restored.
