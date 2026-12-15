// A name follows this host run across viewers. The profile, PTY input,
// task prompt and desktop layout never participate in this edit.
(function(root) {
  function show(session,where,save) {
    if (document.querySelector('dialog.session-name[open]')) return;
    const element = (tag,text) => {
      const node = document.createElement(tag);
      if (text) node.textContent = text;
      return node;
    };
    const dialog = element('dialog'), form = element('form');
    dialog.className = 'session-name';
    const heading = element('h2','Name session');
    heading.id = 'session-name-heading';
    dialog.setAttribute('aria-labelledby',heading.id);
    const context = element('p',[session.profileTitle,session.runId.slice(-6),where].filter(Boolean).join(' · '));
    const field = element('input'), label = element('label');
    label.append(element('span','Session name'));
    field.type = 'text';
    field.placeholder = session.profileTitle;
    field.value = session.title === session.profileTitle ? '' : session.title;
    field.maxLength = 64;
    field.autocomplete = 'off';
    field.autofocus = true;
    label.append(field);
    const help = element('p','Visible to all viewers. Clear to use the profile name.');
    help.id = 'session-name-help';
    field.setAttribute('aria-describedby',help.id);
    const description = element('div');
    description.className = 'session-name-description';
    description.setAttribute('role','region');
    description.setAttribute('aria-label','Session details');
    description.tabIndex = 0;
    description.append(heading,context,help);
    const problem = element('div');
    problem.setAttribute('role','alert');
    const actions = element('footer');
    const cancel = element('button','Cancel'), submit = element('button','Save');
    submit.setAttribute('aria-label','Save name');
    cancel.type = 'button';
    cancel.onclick = () => dialog.close();
    submit.type = 'submit';
    submit.className = 'primary';
    actions.append(cancel,submit);
    description.append(problem);
    form.append(description,label,actions);
    dialog.append(form);
    document.body.append(dialog);
    dialog.onkeydown = event => event.stopPropagation();
    dialog.onclose = () => dialog.remove();
    dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      const name = field.value.trim();
      if ((name || session.profileTitle) === session.title) { dialog.close(); return; }
      field.disabled = submit.disabled = cancel.disabled = true;
      problem.textContent = '';
      try {
        await save({type:'name',id:session.id,wsId:session.wsId,runId:session.runId,previousTitle:session.title,name});
        dialog.close();
      } catch (error) {
        field.disabled = submit.disabled = cancel.disabled = false;
        problem.textContent = error.message || 'Check the connection and reopen this session.';
        field.focus();
        problem.scrollIntoView({block:'nearest'});
      }
    };
    dialog.showModal();
    field.focus();
    field.select();
  }
  function back() {
    const dialog = document.querySelector('dialog.session-name[open]');
    if (!dialog) return false;
    if (!dialog.querySelector('button:disabled')) dialog.close();
    return true;
  }
  const api = {show,back};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ToteSessionName = api;
})(typeof window === 'undefined' ? globalThis : window);
