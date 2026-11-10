# Connect an MCP server with OAuth

[Guides](README.md) · [Français](mcp-oauth.md)

Floppy can use a remote MCP server's tools through your account with browser OAuth. You need a Streamable HTTP MCP address and an OAuth client **already registered with its provider**. This flow does not register an application or expose an API that has no MCP server.

## Set up and sign in

1. Register your client with the provider and allow `http://localhost:8751/oauth/callback`. You can choose another available port or `127.0.0.1`; keep the `/oauth/callback` path. The address must match exactly in Floppy and the provider's settings. Providers requiring a remote HTTPS callback cannot use this local flow.
2. Open **Settings → Connectors → Add a connector → Remote MCP server**. Enter its name and MCP address and choose **OAuth (browser)**.
3. Enter the **OAuth client ID**, the **OAuth client secret** only if required, and the **OAuth scopes** documented for the tools you need. An empty list uses the scopes advertised by the server. The secret is kept in the system password vault. Keep secrets and tokens out of `floppy.yml`, headers and notes.
4. Save. “Sign-in required” is expected. Open the connector's page and click **Sign in**. Complete consent in the browser within five minutes, then return to Settings to check its status and select the tools given to the brain.

Closing the browser tab does not immediately cancel the attempt: **Sign out** does. Sign-in buttons cannot be used by voice. The form's Test button asks you to save the connector and use Sign in.

## Public configuration example

Under `config.servers` in the `tools` entry of `floppy.yml`:

```yaml
contoso:
  label: Contoso
  url: https://mcp.contoso.example/mcp
  cloud: true
  auth:
    type: oauth
    clientId: registered-client-id
    redirectUrl: http://localhost:8751/oauth/callback
    scopes: [files.read]
```

`redirectUrl` and `scopes` are optional. These values illustrate the format, not a real provider. Enter any client secret in the connector's form afterwards. No `auth` means no added authentication; **Token** and **Azure CLI** remain available.

## Slack

The official MCP address is `https://mcp.slack.com/mcp`. Use your MCP-enabled Slack application's client ID and check Slack's application eligibility and approval requirements. Supply a secret when required for your client type. For public desktop clients, Slack documents PKCE opt-in and `localhost` redirects; check those requirements before changing your application. Select user scopes for the tools you need, such as `search:read.public` for public search and `channels:history` for the relevant channel history. Bot scopes are not added implicitly.

Sources: [Slack MCP server](https://docs.slack.dev/ai/slack-mcp-server/), [Slack PKCE and local redirects](https://docs.slack.dev/authentication/using-pkce/). Floppy discovers the OAuth endpoints; do not use them as the MCP address.

## Google

Start with the documentation for the **specific Google MCP server** you want: its address, scopes and IAM requirements depend on the service. Register an OAuth client suitable for the allowed local callback and enter its ID and optional secret in Floppy. This flow supports pre-registered clients without dynamic registration. It does not create Gmail, Calendar or Drive connectors, and OAuth consent does not replace the IAM roles required by a server.

Source: [Authenticate to Google and Google Cloud MCP servers](https://docs.cloud.google.com/mcp/authenticate-mcp). This mode requires compatible OAuth discovery with authorization code and PKCE S256. If a service mandates a different mechanism, follow its documentation and use Token mode where applicable.

## Reconnecting and troubleshooting

Tokens stay in the password vault and refresh automatically when supported. Restarting reuses the session without a browser. A definitive OAuth refusal (revoked grant, invalid client…), expiry without a refresh token, or revocation requires another Sign in click. Changing the server address, client, secret, scopes or callback invalidates the old session.

A network outage, timeout, rate limit or temporarily unavailable provider keeps the session. Retry your request: Floppy retries renewal with the same refresh token, without a browser, with a 30-second timeout per exchange. If the outage prevented the MCP connection at startup, turn the connector off and on to retry with the saved session. Renewal is never repeated in a loop within one call.

**Sign out** removes local tokens, unregisters tools and cancels pending exchanges. It retains the client ID and secret for your next sign-in. To revoke provider permissions, also use your account settings; removing a connector erases its local client secret. Turning it off cancels attempts and closes connections while keeping an established session.

If the local port is busy, choose another and update the provider's registered callback. If the callback is invalid, restart sign-in from Settings. Missing or incompatible metadata requires checking the MCP address and the provider's supported authentication modes; Floppy does not guess OAuth endpoints. Startup and tool calls never open the browser.

This feature is tested with simulated providers and tools, without signing in to real Google or Slack accounts.
