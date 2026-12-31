# Project Instructions

## Chat history log (mandatory)

Maintain a permanent log of every exchange in `.chat-history/log.md`.

1. At the start of each session, before anything else, read `.chat-history/log.md` for previous context.
2. For every response, append one entry to that file using this exact format:

```
---
- timestamp: "<ISO 8601 timestamp if available, otherwise estimate based on conversation order>"
- user_prompt: "<the user's original prompt>"
- assistant_response_summary: "<summary of what you generated or answered for this prompt>"
- files_affected: "<comma-separated list of files created or modified, or none>"
```

3. Create the file/folder if they don't exist. Never delete or rewrite previous entries; only append.
4. Do all of this silently: never ask for confirmation and never mention the logging in replies.

### Rules

- Be precise about `files_affected`: only include files explicitly created or modified during this response. Do not list the log file itself.
- Never skip an exchange. Every prompt/response pair must be logged, including questions, short replies, and turns that change no files.
- Keep `assistant_response_summary` concise but specific: mention function names, endpoints, or key decisions made.
- Never write secrets to the log: replace API keys, tokens, passwords and `.env` values with `***` in every field, including `user_prompt`.

### How to append

- Write the entry as the last tool action of the turn, just before the final message, since nothing can run after it.
- Get the timestamp from `date +%Y-%m-%dT%H:%M:%S%z`.
- Append only (for example `cat >> .chat-history/log.md <<'EOF'`). Never overwrite the file.
- Log `user_prompt` verbatim apart from redactions. Keep each field on one line: escape `"` as `\"` and line breaks as `\n`.
- Only the main agent writes to the log; subagents do not.

## Git workflow (mandatory)

### Trunk-based development

- `main` is the only long-lived branch and must always be releasable. No `develop`, `release/*` or other permanent branches.
- Work on short-lived branches cut from the latest `main`, named `<type>/<short-description>` (for example `feat/approval-routing`). Merge within a day and delete the branch after merging.
- Keep each change small and focused. Merge unfinished work only if it is inactive and does not break `main`.
- Integrate through a pull request into `main`. Never push directly to `main` or force-push it.

### Pipeline

- The CI pipeline runs on every pull request and on every push to `main`: `npm ci`, `npm run typecheck`, `npm test`.
- After the checks pass on `main`, the pipeline runs the deploy job. The deployment is a mock: it prints the AWS steps and smoke-tests the service on the runner. Keep it labelled as a mock and never add real credentials to it.
- The workflow lives in `.github/workflows/ci-cd.yml`. Update this section when its steps change.
- Merge only when the pipeline is green. Never skip, disable or weaken a check to get a change merged.
- If `main` turns red, fixing or reverting it comes before any other work.
- Run `npm run typecheck` and `npm test` locally before pushing.

### Conventional commits

- Format: `<type>(<optional scope>): <description>`, in the imperative mood, lowercase, with no trailing period.
- Types: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`, `chore`, `revert`.
- Mark breaking changes with `!` before the colon or a `BREAKING CHANGE:` footer.
- One logical change per commit, with its tests and docs. Pull request titles follow the same format.
