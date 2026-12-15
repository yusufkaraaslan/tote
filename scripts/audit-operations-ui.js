// Invoked by the real desktop and phone renderers in test:operations-ui.
// Review the complete active surface, including modal dialogs and focus names.
const assert = require('node:assert/strict');

module.exports = async function auditOperations(run, screen) {
  if (!await run('!!window.axe')) await run(require('axe-core').source);
  const failures = await run(`axe.run(document, {
    runOnly:{type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']},
    resultTypes:['violations']
  }).then(r=>r.violations.map(v=>({ rule:v.id, count:v.nodes.length,
    examples:v.nodes.slice(0,4).map(n=>[n.target,n.failureSummary]) })))`);
  assert.deepEqual(failures, [], screen + ' accessibility findings\n' + JSON.stringify(failures,null,2));
};
