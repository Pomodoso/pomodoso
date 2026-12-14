# Pomodoso MCP changelog

## 0.1.3 (unreleased)

- Assign a same-workspace project when creating or updating a task. Pass `null` on update to clear the assignment.
- Read task project IDs and Related links from `get_task`, `list_tasks`, `get_today`, and `get_pending` without changing the existing `extra` payload.
- Add and remove Related links by URL with a task revision. Adding an existing URL preserves its label; removing a missing URL is a no-op. No-ops do not use quota. Link writes return receipts, not saved task content.
