# T3 Code in Floppy

Floppy tracks T3 Code threads, announces waiting states and completed runs, and sends your instructions after approval. Orca and T3 Code can both stay enabled in the Agents window.

## Enable the connector

1. Open T3 Code and its projects.
2. In Floppy, open **Settings → Connectors**, add **T3 Code** and enable it.
3. Select the native `t3` program if it is not found automatically. It must support `thread` and `auth session issue`. Script launchers are not supported.
4. Under **Projects to track**, enter one project folder per line (up to eight). Leave it empty to use Floppy's workspace.
5. Keep **Immediate notifications** enabled. If needed, adjust the local server address and data folder under advanced options. Defaults: `http://127.0.0.1:3773` and the default `t3` data folder. Both must refer to the same T3 Code instance.

Nothing needs installing in T3 Code: the Floppy connector subscribes directly to its local stream using a temporary read-only token. The token is neither displayed nor stored in configuration.

The connector shows **immediate notifications** when the stream is available. Otherwise, periodic checks continue (every fifteen seconds by default), and Floppy tries to reconnect. If T3 Code is unavailable, the latest observations remain visible with their timestamps. This integration uses T3 Code's interface protocol; changes to that protocol may require a connector update. Validation with a real instance is still pending.

## Talk about agents

- “List my T3 Code agents.”
- “Show details for Migration in T3 Code.”
- “Tell Migration in T3 Code to continue testing.”
- After a list: “Tell the second one to check the documentation.”

Floppy asks for approval before sending and checks the target again. If an agent is busy, the instruction is queued. Answer pending permission requests or questions directly in T3 Code. Sends with uncertain delivery are never retried automatically.

## Choose announcements

**T3 Code agent announcements** offers **Say everything**, **Waiting and failures** (default), or **Nothing**. By default, other completed runs appear without being read aloud. **Nothing** keeps tracking active.

A completed run does not prove that the task succeeded; Floppy makes this distinction. Historical completions are not announced at startup. Tracking covers configured projects and their main threads; internal subagents are excluded. This connector's history stays in memory, limited to 48 hours and 300 events, and starts over on restart.
