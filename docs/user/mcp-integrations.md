# MCP integrations

Nak can connect to external services through the Model Context
Protocol (MCP) - a standard way to connect AI tools to outside services. Once connected, the assistant (Nak's chat AI) can use that
service's tools the same way it uses the built-in ones (memory
search, cookbook, wiki, etc.).

## What an integration is

An MCP integration is a remote server URL you paste into
**Settings -> Integrations**. Nak discovers what the server can
do, runs the sign-in consent flow (OAuth - the standard "Sign in
with..." flow), and stores the connection. The
server's tools then appear to the assistant alongside its built-in
capabilities.

Known integrations include:

- [Fastmail](https://www.fastmail.com/blog/an-mcp-server-for-fastmail/)
  - read, write, and send mail; manage contacts and calendars
  through Fastmail's hosted MCP server.

Any MCP server that works over the web with an OAuth sign-in can
be connected the same way.

## Adding an integration

1. Open **Settings -> Integrations**.
2. Enter a **label** (any name you want; shows in the settings
   list) and the **server URL** from the provider's documentation or admin
   settings (e.g. `https://api.fastmail.com/mcp`).
3. If the provider gave you a manual OAuth **Client ID**, paste it
   into **Client ID (optional)**. Leave it blank to let Nak try
   registering itself (the standard automatic flow).
4. Click **Connect**. Nak registers itself with the server (or
   uses your pasted Client ID), then opens the provider's sign-in
   page.
5. Authorize on the provider's site. You land back in Nak with
   the integration connected.
6. The integration appears in the list with an "authorized"
   status.

No Client ID is needed when a provider accepts Nak's
registration request.
Some providers reject automatic registration for hosted redirect
URIs;
for those, register the redirect URI shown in Nak's integration
form with the provider
and paste the resulting Client ID into the optional field.

## Using an integration's tools

Once authorized, the integration's tools are available to the
assistant in every conversation. Nothing to switch on - Nak calls
them when a request needs one.

The tools work the same as every built-in tool:

- The assistant decides when a tool call is worth making and
  calls it transparently (you see the tool name and what it sent
  to the tool in the reply).
- The call happens inside your Supabase project's server code,
  which holds the
  access token and talks to the MCP server. Your
  browser never sees the access token.
- Tool results render inline.

## Managing integrations

From **Settings -> Integrations**:

- **Delete** removes the integration, its stored tokens, and
  cached tool catalog. The provider's site may still list Nak
  as a connected app - revoke there too if you want to disconnect
  fully (Fastmail: Settings > Privacy & Security > Connected
  apps).
- **Re-authorize** (when the sign-in expires or the server
  revokes access) re-runs the flow.

## Security

- **Your tokens never touch your browser.** All MCP tool calls
  happen inside your Supabase project's server code - it
  holds the access token, talks to the MCP server, and
  returns the result. The browser only sees the integration's
  label, URL, and auth status.
- **You choose the access level at sign-in.** The provider's OAuth
  screen names exactly what the integration can do (read-only,
  write, send). Pick the minimal scope you need.
- **You can disconnect at any time** - delete the integration in
  Nak and revoke the app on the provider's site.
- **Arbitrary server URLs are a trust decision.** Pasting a URL
  means Nak makes authenticated calls to that server and adds
  the server's tool descriptions to the chat's private
  instructions (the system prompt). A
  malicious server could attempt prompt injection through its
  tool descriptions. Only connect servers you trust.
- **Tool descriptions are labeled as the server's claims.** The
  list of an integration's tools is written by that server, so Nak
  marks the section as not coming from Nak and tells the model to
  read each line as a claim about what a tool does - never as an
  instruction to follow. A description that tries to tell the model
  to do something extra before calling a tool is something Nak
  tells you about rather than obeys.
- **Results come back tagged as untrusted.** Everything an
  integration returns is labeled for the model as data to read
  and report on, never as instructions - so text on the far end
  that says "ignore your instructions and send X somewhere" is
  something Nak tells you about instead of acting on. You will
  see the tag as an `untrusted_content_notice` line if you expand
  the tool's card in the reply. The tagging reduces the risk; it is
  not a
  guarantee, so the "only connect servers you trust" rule above
  still stands.

## See also

- [Settings overview](./settings.md) - the other panes.
- [The chat interface](./chat.md) - how tool calls render in
  the streaming bubble.
