# @tunnckocore/pi-gpt-fast-mode

Fast mode for supported GPT models in Pi, including GPT-6.2 Astra and Sol.

This package adds one command:

```text
/fast
```

Run it once and supported GPT requests get `service_tier: "priority"`.
Run it again and they stop.

Manual `/compact` and automatic compaction requests do not get the Fast service tier from this extension. Fast mode stays enabled for normal conversation and resumes after compaction succeeds, fails, or is cancelled.

Default is off. As it should be.

## What it actually does

Pi already lets you lower reasoning with things like `:low`. That is not the same thing as Codex CLI Fast mode.

Fast mode is a service tier supported by both the `openai` and `openai-codex` providers. This extension patches the provider payload before the request leaves Pi:

```json
{
  "service_tier": "priority"
}
```

Built-in support covers the same model IDs on `openai` and `openai-codex`:

```text
gpt-5.4
gpt-5.4-mini
gpt-5.5
gpt-5.6
gpt-5.6-sol
gpt-5.6-terra
gpt-5.6-luna
gpt-6-astra
gpt-6-sol
gpt-6-luna
gpt-6.1-sol
gpt-6.2-astra
gpt-6.2-sol
```

The [OpenAI API Fast mode guide](https://developers.openai.com/api/docs/guides/fast-mode) documents both `service_tier: "priority"` and `service_tier: "fast"` as equivalent for supported models. This extension uses `"priority"` for both providers.

Pi 0.99.0 added **Sign in with ChatGPT** under `/login openai`. This uses a ChatGPT subscription OAuth token with the OpenAI Responses endpoint, while `openai-codex` is the legacy subscription provider using the ChatGPT backend. The extension patches requests for both. Pi forwards `service_tier` for the new login flow. A live probe on 2026-09-30 using ChatGPT subscription OAuth credentials and `gpt-6-luna` found the same behavior on both endpoints: `"priority"` was accepted (HTTP 200), but the completed response reported `service_tier: "default"`; `"fast"` was rejected (HTTP 400, `Unsupported service_tier: fast`). This verifies parameter acceptance for that model/account, not successful Fast processing. The API guide's equivalence statement should not be assumed to apply to these subscription flows.

## Install

From GitHub:

```bash
pi install git:github.com/tunnckoCore/pi-gpt-fast-mode
```

Try it without installing:

```bash
pi --no-extensions -e git:github.com/tunnckoCore/pi-gpt-fast-mode
```

Or from a local checkout:

```bash
pi -e ./pi-gpt-fast-mode
```

or npm

```bash
pi install npm:@tunnckocore/pi-gpt-fast-mode
```

## Use

Run `/fast` inside Pi to toggle Fast mode.

### Allow a new model

Select the GPT model on `openai` or `openai-codex` and run:

```text
/fast allow
```

The command saves the current provider and model ID in `pi-gpt-fast-mode.allowedModels` in Pi's global settings. It works offline and requires no API key. Use `/fast` to turn Fast mode on. To undo an entry, remove it from `allowedModels` and reload Pi.

## Footer status

When Fast mode is enabled, the footer shows its current state:

```text
[fast]
```

If Fast mode is enabled for a model this extension does not support, it remains enabled for the session but the footer makes that clear:

```text
[fast(unsupported)]
```

The indicator updates when the model changes and disappears when Fast mode is disabled.

## Default state

Fast mode starts off by default.

To start every session with Fast mode on, add this to Pi's global settings file:

```json
{
  "pi-gpt-fast-mode": {
    "enabled": true
  }
}
```

Set `enabled` to `false` to start disabled again. The `/fast` command still toggles either way.

The extension looks for that file in this order:

1. `$PI_CODING_AGENT_DIR/settings.json`
2. `$XDG_CONFIG_HOME/pi/agent/settings.json`
3. `$XDG_CONFIG_HOME/pi/settings.json`
4. `~/.pi/agent/settings.json`

If `XDG_CONFIG_HOME` is unset, it tries `~/.config` for the XDG paths.

## Keybinding setting

The default shortcut is `ctrl+alt+f` (F for Fast), leaving `ctrl+alt+m` available for display mode switching.

To change it, add this field to Pi's global keybindings file. The value should be an array:

```json
{
  "pi-gpt-fast-mode": ["ctrl+alt+f"]
}
```

Multiple shortcuts work too:

```json
{
  "pi-gpt-fast-mode": ["ctrl+alt+f", "ctrl+alt+shift+f"]
}
```

Set it to an empty array to disable the shortcut:

```json
{
  "pi-gpt-fast-mode": []
}
```

`ctrl+m`, `enter`, and `return` are ignored because many terminals encode Enter as `ctrl+m`.

The extension looks for that file in this order:

1. `$PI_CODING_AGENT_DIR/keybindings.json`
2. `$XDG_CONFIG_HOME/pi/agent/keybindings.json`
3. `$XDG_CONFIG_HOME/pi/keybindings.json`
4. `~/.pi/agent/keybindings.json`

If `XDG_CONFIG_HOME` is unset, it tries `~/.config` for the XDG paths.

## Caveats

This is a payload patch, not first-class Pi core support.

It requests the Fast service tier from OpenAI or Codex; the request alone does not confirm which tier the server actually uses. But Pi's own pricing display may not perfectly explain the increased usage if the upstream response does not report the tier back clearly.

Fast mode availability varies by model and data residency region. See the [OpenAI API Fast mode guide](https://developers.openai.com/api/docs/guides/fast-mode).

## Test

Use Bun for development:

```bash
bun install --frozen-lockfile
bun run test
bun run typecheck
```

The test mocks the Pi extension API and checks the only things worth checking here:

- default is off
- `/fast` turns it on
- `/fast` turns it off
- manual, threshold, and overflow compaction skip Fast and restore it after success, failure, or cancellation
- the footer reflects supported and unsupported active models
- supported models, including GPT-6.2 Astra and Sol, get patched on both OpenAI providers only while Fast mode is enabled
- `/fast allow` saves support for the selected provider and model across sessions
- keybinding config is loaded

No fake testing theater. Just enough net under the wire.
