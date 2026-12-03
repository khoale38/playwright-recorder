(() => {
  if (window.__pwRecorderHooks) return;
  window.__pwRecorderHooks = true;
  let answers = [];
  document.addEventListener('__pwrec_arm_dialog', (e) => {
    try {
      answers = JSON.parse(e.detail);
    } catch {}
  });
  const report = (detail) => document.dispatchEvent(new CustomEvent('__pwrec_dialog', { detail: JSON.stringify(detail) }));
  const answerFor = (kind, answer) => {
    if (kind === 'confirm') return answer.accept;
    if (kind === 'prompt') return answer.accept ? answer.value ?? '' : null;
    return undefined;
  };
  for (const kind of ['alert', 'confirm', 'prompt']) {
    const original = window[kind];
    window[kind] = function (message = '', defaultValue) {
      const text = String(message);
      if (answers.length) {
        const answer = answers.shift();
        report({ kind, message: text, accept: answer.accept, value: answer.value, replayed: true });
        return answerFor(kind, answer);
      }
      const result = original.call(this, message, defaultValue);
      const accept = kind === 'alert' ? true : kind === 'confirm' ? result : result !== null;
      report({ kind, message: text, accept, value: kind === 'prompt' && result !== null ? result : undefined });
      return result;
    };
  }
})();
