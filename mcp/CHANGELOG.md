# Pomodoso MCP changelog

## 0.1.5

- App select fields: an exact option value now always wins, even when another option uses the same text as its label. Labels are matched only when no value matches, so a write is ambiguous only when several labels match.
- Tool descriptions document both `app_record_select_ambiguous` and `app_record_select_unknown`, which list the field's options.

## 0.1.4

- Set the app’s Task ID field with `ticket_id` in `create_task` and `update_task`. On update, omit it to keep the value or pass `null` to clear it.
- Read Task ID in `get_today` and `get_pending`, as well as `get_task` and `list_tasks`.
- Use the existing `add_task_link` tool once per ticket or PR URL to add references without replacing earlier links.

## 0.1.3

- Assign a same-workspace project when creating or updating a task. Pass `null` on update to clear the assignment.
- Read task project IDs and Related links from `get_task`, `list_tasks`, `get_today`, and `get_pending` without changing the existing `extra` payload.
- Add and remove Related links with a task revision. Adding an existing URL preserves its label. Removal matches the exact saved text, including legacy links such as `mailto:`; removing a missing URL is a no-op. No-ops do not use quota. Link writes return receipts, not saved task content.
