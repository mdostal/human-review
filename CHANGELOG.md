# Changelog

## Unreleased

- **Votum's messages** are shown whole, with the conversation, the warnings and the same steps as Human Review's own.
- **What Votum says**, such as that an earlier round may have been sent already, stands above the message.
- **Read on** moves one screen at a time, so nothing on the way to the end is skipped.
- **History** holds Votum's requests too, page by page, with search over all of it and a full page for each.
- **Stop all** stops Votum too, and says so when that failed.
- **Notifications** also for Votum's requests that arrived while Human Review was off.
- **Hidden characters:** thousands more are found and written out, such as unassigned ones that show nothing.
- Fixed: the word "null" at the top of the page while everything is stopped.

## 0.1.0 (2026-12-24)

The first release.

- **Requests:** apps ask for one exact message or action. Requests with no reason, no contact type or an unfilled placeholder are refused.
- **Page:** list, request, edit, refuse with a reason, history and settings, for phones and computers.
- **Approvals:** signed with a passkey, for one text and one use. Cancelled if the conversation moves on.
- **Settings per kind:** who approves, how many, how long it lasts, and what no answer means.
- **Notifications** without content, and **Stop all**.
- **Log** that shows if it was changed.
- **Passkey check as an adapter**, with Portunus as the default.
- **Votum's requests** in the same list.
- **Guard** for Claude Code and Codex. It is not tested in Codex yet.
