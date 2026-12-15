// The terminal owns the selection. Show the host's plain-text view for
// review and send only a single Enter tied to that exact screen. A reminder
// acknowledgement or a message draft never counts as a permission choice.
export function createPermissionChoice({refresh, notice, sending, controls}) {
  const $ = id => document.getElementById(id);
  const dialog = $('choice-dialog'), review = $('choice-review');
  let target = null, pending = null, ticket = null;
  function cancel() {
    pending = ticket = null;
    $('choice-screen').textContent = $('choice-target').textContent = '';
    if (dialog.open) dialog.close();
  }
  function same(next) {
    return target && next && target.client === next.client && target.key === next.key &&
      target.request.runId === next.request.runId && target.request.permissionId === next.request.permissionId &&
      target.request.attentionId === next.request.attentionId && target.sent === next.sent;
  }
  function render(next) {
    if (!same(next)) cancel();
    target = next;
    const guarded = !!next;
    $('workspace').toggleAttribute('data-choice', guarded);
    $('choice-strip').hidden = !guarded;
    if (!guarded) return;
    if ($('message-editor').open) $('message-editor').close();
    if (document.activeElement === $('draft')) $('draft').blur();
    review.disabled = !!pending || !next.writable;
    review.textContent = next.sent ? 'Check status' : 'Review choice';
    for (const b of $('choice-strip').querySelectorAll('[data-key]')) b.disabled = review.disabled || next.sent;
    if (!next.writable) cancel();
  }
  function reload() { refresh().catch(error=>notice(error.message)); }
  review.onclick = async () => {
    if (!target || pending || review.disabled || dialog.open) return;
    const action = pending = {};
    controls();
    try {
      const preview = await target.client.call('pty:choice',[target.request]);
      if (pending !== action) return;
      if (!preview?.token || typeof preview.screen !== 'string' || !preview.screen.trim() ||
          !!preview.sent !== target.sent) throw Error('Request changed. Check the terminal again.');
      ticket = preview.token;
      $('choice-screen').textContent = preview.screen;
      $('choice-target').textContent = $('editor-target').textContent;
      $('choice-title').textContent = preview.sent ? 'Check permission status' : 'Review permission';
      $('choice-send').hidden = preview.sent;
      $('choice-warning').textContent = preview.sent ?
        'Enter was sent. Wait for the agent or resume typing after the menu closes.' :
        'Enter can approve the selected action. If the selection is unclear, cancel and check the terminal.';
      dialog.showModal();
      $('choice-cancel').focus();
      $('choice-screen').scrollTop = $('choice-screen').scrollHeight;
    } catch (error) {
      if (pending === action) { notice(error.message); reload(); }
    } finally {
      if (pending === action) { pending = null; controls(); }
    }
  };
  async function decide(resume) {
    if (!dialog.open || !ticket || !target?.writable || (!resume && target.sent)) return;
    if (resume && !confirm('Has the permission menu closed? Resume typing only after it disappears. This sends no input.')) return;
    const token = ticket, {client, key, request} = target;
    cancel();
    sending.add(key);
    controls();
    try {
      if (resume) {
        const receipt = await client.call('pty:choice',[{...request,resumeToken:token}]);
        if (!receipt?.resumed) throw Error('Check the terminal before resuming.');
      } else {
        const inputId = crypto.randomUUID();
        const receipt = await client.call('pty:submit',[{...request,choiceToken:token,inputId,data:'\r'}]);
        if (!receipt?.accepted || receipt.inputId !== inputId) throw Error('Delivery unconfirmed. Check the terminal first.');
        notice('Enter sent. Waiting for the agent.');
      }
    } catch (error) {
      notice(error.message + ' Check the terminal before trying again.');
    } finally {
      try { await refresh(); } catch (error) { notice(error.message); }
      sending.delete(key);
      controls();
    }
  }
  $('choice-cancel').onclick = cancel;
  $('choice-send').onclick = () => decide(false);
  $('choice-resume').onclick = () => decide(true);
  dialog.onclose = () => { if (!pending && !dialog.open) cancel(); };
  return {render, cancel};
}
