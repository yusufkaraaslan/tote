// Stable commands for providers which support POSIX command hooks. Only
// categorical event names cross the boundary. Never interpolate hook input,
// include chat text in a command or return a permission decision.
(function(root) {
  const entry = (event, matcher) => ({
    ...(matcher ? {matcher} : {}),
    hooks:[{type:'command', timeout:3, command:
      'if [ -n "$TOTE_SIGNAL_FILE" ] && [ -f "$TOTE_SIGNAL_FILE" ]; then printf "%s\\n" ' + event +
      ' >> "$TOTE_SIGNAL_FILE" 2>/dev/null || :; fi'}],
  });
  function settings(source) {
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
