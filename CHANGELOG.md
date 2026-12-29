# Changelog

## Unreleased

- **Your own kinds of approval:** an app can send its own fields, such as for paying an invoice, and the page shows each field clearly. A value can be marked as code, to be shown exactly.
- **MCP server:** `human-review mcp` lets an agent ask, wait, use the approval and report. It can't approve, resume or change settings.
- **API version and description:** `GET /v1/openapi.json` describes the API, the header `Human-Review-API` gives its version, and the tests check both against the running service.
- **Recipes**, each tested: a shell script, a CI step, an agent over MCP and a Python app over HTTP. The demo prints a token for your own first request.

- **Votum's messages** are shown whole, with the conversation, the warnings and the same steps as Human Review's own.
- **What Votum says**, such as that an earlier round may have been sent already, stands above the message.
- **Read on** goes to the next part you haven't seen. **Approve** comes only after every line of the warnings, what Votum says, the conversation, findings and the message has been on the screen, also on low screens and after a jump to the end. The reason, who asked, the links and what Votum records stand below, and reading them isn't enforced. While you are zoomed in with two fingers, nothing counts as read.
- **The conversation** stands next to the message, with its id.
- **Recipients** stand one by one, and an attachment's hash is shown whole.
- **History** holds Votum's requests too, page by page, with search over all of it and a full page for each.
- **Stop all** stops Votum too, says so when that failed, and shows when Votum was resumed since, also while a request is open. It works while the list still loads.
- **A lost answer:** when nobody confirmed your answer, the page says that it isn't known whether it counts.
- **Notifications** also for Votum's requests that arrived while Human Review was off.
- **Hidden characters:** thousands more are found and written out, such as unassigned ones that show nothing.
- Fixed: a Votum that took over 5 seconds left the page empty.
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
