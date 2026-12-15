// Stable commands for providers which support POSIX command hooks. Only
// categorical event names cross the boundary. Never interpolate hook input,
// include chat text in a command or return a permission decision.
(function(root) {
  function settings(source) {
    const marker = source === 'codex' ? '${TOTE_CODEX_SIGNAL_FILE:-}' : '${TOTE_SIGNAL_FILE:-}';
    const entry = (event, matcher) => ({
      ...(matcher ? {matcher} : {}),
      // A provider writes its event as JSON on stdin. Discard the whole
      // pipe so an early shell exit cannot break that write. Never read
      // from an interactive terminal or expose the payload to the shell.
      hooks:[{type:'command', timeout:3, command:
        'if [ ! -t 0 ]; then /bin/cat >/dev/null 2>/dev/null || :; fi; ' +
        'if [ -n "' + marker + '" ] && [ -f "' + marker + '" ]; then printf "%s\\n" ' + event +
        ' >> "' + marker + '" 2>/dev/null || :; fi'}],
    });
    const hooks = {
      SessionStart:[entry('online')],
      UserPromptSubmit:[entry('working')],
      PermissionRequest:[entry('permission')],
      Stop:[entry('review')],
    };
    if (source === 'claude') {
      // Claude also emits PermissionRequest for its free-text question UI.
      // A different tool asking for permission must win over a previous question.
      hooks.PermissionRequest = [entry('permission','^(?!AskUserQuestion$).*')];
      hooks.PreToolUse = [entry('reply','^AskUserQuestion$')];
      hooks.PostToolUse = [entry('answered','^AskUserQuestion$')];
      hooks.PostToolUseFailure = [entry('answered','^AskUserQuestion$')];
      hooks.Notification = [
        entry('permissionHint','^permission_prompt$'),
        entry('reply','^(elicitation_dialog|elicitation_url_dialog)$'),
        entry('answered','^(elicitation_complete|elicitation_response)$'),
      ];
      hooks.StopFailure = [entry('failed')];
    }
    return {hooks};
  }
  const api = {settings};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ToteAgentHooks = api;
})(typeof window !== 'undefined' ? window : globalThis);
