# Scriptable Pipelines — `agent.run` RPC

WOTANN's KAIROS daemon exposes an `agent.run` JSON-RPC method that
lets you invoke the full agent loop (model + tools + iteration) as a
one-shot command. Send a prompt over the local Unix Domain Socket,
get the final text back as a single response. No streaming, no
session state, no per-call setup cost beyond connecting to a daemon
that's already running.

The point: collapse multi-step CLI pipelines (one `wotann …` per
step, each spinning up its own runtime) into single zero-overhead
RPC calls. Pair it with `xargs`, GNU parallel, `find -exec`, or your
favorite scripting language to turn the daemon into a personal
agent micro-service.

This is **local-only**. Paired companion devices (phone, watch)
cannot call `agent.run` — they use `chat.send` instead, which has
per-session auth and streaming. `agent.run` callers must have read
access to `~/.wotann/session-token.json` (chmod 0600, owner-only).

---

## 1. Prerequisites

1. The daemon must be running: `wotann daemon start`.
2. The socket path defaults to `~/.wotann/kairos.sock` on macOS/Linux
   and a named pipe under `\\.\pipe\` on Windows.
3. The session token lives in `~/.wotann/session-token.json` and is
   regenerated on every daemon restart. Read it once at the start of
   your script; do not log it.

---

## 2. Request shape

```jsonc
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "agent.run",
  "params": {
    "prompt": "summarize this log: <paste-here>",
    "options": {
      "model": "claude-sonnet-4", // optional — runtime default if omitted
      "provider": "anthropic", // optional — runtime default if omitted
      "maxIterations": 8, // optional — defaults to 8, hard-capped at 32
    },
  },
  "metadata": {
    "X-WOTANN-Token": "<session token from ~/.wotann/session-token.json>",
  },
}
```

Required: `prompt` (non-empty string after trim).
Optional: every field under `options`. Unknown fields are ignored.

---

## 3. Response shape

### Success

```jsonc
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "ok": true,
    "output": "Final assistant text aggregated across all iterations.",
    "tokensUsed": 1234,
    "durationMs": 4821,
  },
}
```

### Failure

```jsonc
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "ok": false,
    "error": "network unreachable", // or any runAgent / runtime error
    "tokensUsed": 0, // present when at least one chunk was consumed
    "durationMs": 41, // time the handler spent before failing
  },
}
```

The handler **never throws** to the JSON-RPC envelope on agent
failures — every recoverable error is surfaced as
`{ ok: false, error }`. Only transport-level errors (malformed JSON,
unknown method, missing auth) come back as `error.code` in the
envelope.

---

## 4. Examples

### 4.1 `curl` + Unix socket

```bash
TOKEN=$(jq -r .token "$HOME/.wotann/session-token.json")
SOCK="$HOME/.wotann/kairos.sock"

curl --silent --unix-socket "$SOCK" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "agent.run",
    "params": {
      "prompt": "Draft a conventional commit message for the staged diff above."
    },
    "metadata": { "X-WOTANN-Token": "'"$TOKEN"'" }
  }' \
  "http://localhost/" \
  | jq -r '.result.output'
```

The `http://localhost/` URL is a placeholder — `curl` ignores the
host when `--unix-socket` is given. The daemon answers any path.

### 4.2 Python — collapse three CLI steps into one

```python
#!/usr/bin/env python3
"""Read a file, ask the daemon to summarize it, print the summary."""
import json, os, socket, sys, pathlib

WOTANN = pathlib.Path.home() / ".wotann"
SOCK = WOTANN / "kairos.sock"
TOKEN = json.loads((WOTANN / "session-token.json").read_text())["token"]

def agent_run(prompt: str, *, model: str | None = None) -> dict:
    request = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "agent.run",
        "params": {
            "prompt": prompt,
            **({"options": {"model": model}} if model else {}),
        },
        "metadata": {"X-WOTANN-Token": TOKEN},
    }
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.connect(str(SOCK))
        s.sendall((json.dumps(request) + "\n").encode())
        # The daemon uses newline-delimited JSON over UDS.
        buf = b""
        while not buf.endswith(b"\n"):
            chunk = s.recv(65536)
            if not chunk:
                break
            buf += chunk
    return json.loads(buf.decode())["result"]

if __name__ == "__main__":
    text = pathlib.Path(sys.argv[1]).read_text()
    result = agent_run(f"Summarize the following in 3 bullets:\n\n{text}")
    if not result.get("ok"):
        sys.exit(f"agent.run failed: {result.get('error')}")
    print(result["output"])
    print(f"\n[tokens={result['tokensUsed']} duration={result['durationMs']}ms]",
          file=sys.stderr)
```

### 4.3 Bash — fan out N prompts in parallel

```bash
#!/usr/bin/env bash
# Translate every English .md file in docs/ into French, in parallel.
set -euo pipefail
TOKEN=$(jq -r .token "$HOME/.wotann/session-token.json")
SOCK="$HOME/.wotann/kairos.sock"

translate_one() {
  local file="$1"
  local body
  body=$(cat "$file")
  curl --silent --unix-socket "$SOCK" "http://localhost/" \
    -H "Content-Type: application/json" \
    -d "$(jq -nc \
      --arg prompt "Translate the following Markdown to French, preserve formatting:\n\n$body" \
      --arg token "$TOKEN" \
      '{jsonrpc:"2.0",id:1,method:"agent.run",params:{prompt:$prompt},metadata:{"X-WOTANN-Token":$token}}')" \
    | jq -r '.result.output' \
    > "${file%.md}.fr.md"
}

export -f translate_one
export TOKEN SOCK

# Up to 4 in flight at once.
find docs -maxdepth 1 -name '*.md' -print0 \
  | xargs -0 -n1 -P4 -I{} bash -c 'translate_one "$@"' _ {}
```

---

## 5. Tuning

- **`maxIterations`** — capped at 32 server-side. The default of 8
  matches the TUI's runtime loop. Bump it for long agentic tasks
  (multi-step refactors, large research synthesis). Each iteration
  is at most one model turn + N tool calls.
- **`model` / `provider`** — pass these to override the runtime
  defaults. Useful for routing certain pipelines to a cheap model
  (e.g. `claude-haiku-3.5` for log summaries) and others to a
  flagship (e.g. `claude-sonnet-4` for code edits).
- **Tools** — `agent.run` enables the full agent tool surface
  (Bash, Read, Write, Edit, Grep, Glob, Task, WebSearch, …). The
  permission mode comes from the runtime, so set the daemon's
  permission mode to `auto-approve` (or `autonomous`) before running
  unattended scripts.

---

## 6. Comparison with `chat.send`

| Feature          | `agent.run`                             | `chat.send`                                |
| ---------------- | --------------------------------------- | ------------------------------------------ |
| Streaming        | No — full output in single response     | Yes — `stream.text` / `stream.done` events |
| Session state    | None — one-shot                         | Per-conversation history                   |
| Companion access | Local-only                              | Allowed                                    |
| Intended caller  | Shell scripts, cron jobs, language SDKs | TUI, Desktop, iOS, Watch                   |
| Auth             | Session token (UDS / pipe)              | Session token OR companion auth            |

If you're scripting on the same machine as the daemon and don't need
streaming → use `agent.run`. Otherwise → use `chat.send`.

---

## 7. Failure modes (and what to do about them)

| Symptom                                          | Cause                                                                   | Fix                                                                                  |
| ------------------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `{ok:false, error: "Runtime not initialized"}`   | Daemon is running but has no active provider configured.                | Run `wotann auth` (or set `ANTHROPIC_API_KEY` / equivalent) and restart.             |
| `{ok:false, error: "prompt is required ..."}`    | Prompt was missing / whitespace-only.                                   | Send a non-empty prompt.                                                             |
| `error.code: -32601 ("Method not found")`        | Daemon predates Hermes Gap 6.                                           | Upgrade wotann; `agent.run` ships in 0.5.90+.                                        |
| `error.code: -32000 ("agent.run is local-only")` | A companion-paired device tried to call `agent.run` over the WebSocket. | Call from a local process with access to the session-token file, or use `chat.send`. |
| `ECONNREFUSED` connecting to the socket          | Daemon is not running.                                                  | `wotann daemon start`.                                                               |

---

## 8. See also

- `src/daemon/kairos-rpc.ts` — `agent.run` handler implementation.
- `src/core/runtime-agent-loop.ts` — the underlying `runAgent` generator.
- `tests/daemon/kairos-rpc-agent-run.test.ts` — handler contract tests.
- `docs/AUTH.md` — session token / companion auth details.
