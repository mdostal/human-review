# Recipes

Four short ways to connect, each in [`examples/recipes`](../examples/recipes). `test/recipes.test.ts` runs every one of them as written against a real service.

Each needs an app token from **Settings** → **Apps**, allowed to ask for the kinds it uses. To try them on the demo, `npm run demo` prints a token for an app called "Your app", which may ask for `message.send`, `pull-request.merge`, `deploy.release` and `invoice.pay`.

## A shell script

[`approve-then-run.sh`](../examples/recipes/approve-then-run.sh) runs a command only after a person approved that exact command.

```bash
export HUMAN_REVIEW_TOKEN=hr_…
examples/recipes/approve-then-run.sh "Release 2.4: the tests pass and the notes are written." -- ./release.sh 2.4
```

The person sees the command, quoted as the shell runs it, and the folder. The command doesn't get `HUMAN_REVIEW_TOKEN`. The exit code is the command's, or 1 if it wasn't approved. If the result can't be reported afterwards, a line says so and the exit code stays the command's. `HUMAN_REVIEW_KIND` sets the kind (default `deploy.release`), and `HUMAN_REVIEW_KEY` gives the run an id, so that running it again doesn't ask twice.

## A CI step

[`github-actions.yml`](../examples/recipes/github-actions.yml) deploys only after approval. The service answers apps on `127.0.0.1` only, so the job needs a self-hosted runner on the machine where Human Review runs.

```yaml
      - name: Deploy after approval
        env:
          HUMAN_REVIEW_TOKEN: ${{ secrets.HUMAN_REVIEW_TOKEN }}
          HUMAN_REVIEW_DIR: /opt/human-review
          HUMAN_REVIEW_KEY: deploy-${{ github.run_id }}-${{ github.run_attempt }}
        run: '"$HUMAN_REVIEW_DIR/examples/recipes/approve-then-run.sh" "Deploy $GITHUB_SHA to production. It was pushed to $GITHUB_REF_NAME." -- ./deploy.sh "$GITHUB_SHA"'
```

The values from GitHub reach the script as environment variables and not inside the command, so a branch name can't inject a command. Running the step again with the same key gets the same request back, already used, so it doesn't deploy again. A re-run in GitHub has a new attempt number and asks again.

## An agent over MCP

`human-review mcp` is an MCP server on stdin and stdout. Its tools are `ask_for_approval`, `wait_for_answer`, `use_approval` and `report_result`. It has no tool that approves, resumes or changes settings, because it holds an app's token and an app can't do those things.

For Claude Code, put [`mcp.json`](../examples/recipes/mcp.json) in the project as `.mcp.json`, with the path to your clone:

```json
{
  "mcpServers": {
    "human-review": {
      "command": "node",
      "args": ["/path/to/human-review/src/cli.ts", "mcp"],
      "env": { "HUMAN_REVIEW_TOKEN": "${HUMAN_REVIEW_TOKEN}", "HUMAN_REVIEW_URL": "${HUMAN_REVIEW_URL:-http://127.0.0.1:7806}" }
    }
  }
}
```

Claude Code fills in `${HUMAN_REVIEW_TOKEN}` from its own environment. A refused request comes back as a tool error that starts with "Don't send".

## An app in another language, over HTTP

[`ask.py`](../examples/recipes/ask.py) is a Python app with nothing but the standard library. It asks to pay an invoice, with its own kind `invoice.pay` and its own fields, waits, and pays only the fields that were approved.

```bash
HUMAN_REVIEW_TOKEN=hr_… python3 examples/recipes/ask.py
```

Any language works the same way. [The API](api.md) lists the calls, and the service describes them at `GET /v1/openapi.json`.
