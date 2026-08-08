# GPT Fast Mode

This context defines the user-facing language for the Pi extension that controls GPT Fast mode.

## Language

**Fast mode**:
A session preference that requests faster service for eligible GPT models.
_Avoid_: speed mode, priority mode

**Enabled**:
The user's Fast mode preference is on for the current session, whether or not the active model is eligible.
_Avoid_: active, applied

**Supported model**:
A GPT model for which Fast mode can be applied.
_Avoid_: eligible model, compatible model

**Unsupported model**:
The active model cannot use Fast mode. Fast mode may remain enabled, but it is not applied to requests for this model.
_Avoid_: disabled model

**Footer indicator**:
The compact footer label that communicates both the session preference and whether the active model supports it.
_Avoid_: footer status, status item

**Session default**:
The Fast mode state used when a new session starts.
_Avoid_: persistent toggle, global toggle
