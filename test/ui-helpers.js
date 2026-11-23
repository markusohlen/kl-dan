// Injected into the renderer by the UI tests (test/drive.js exec). Simulates keyboard input at the DOM level.
window.__t = {
  key(key, opts) {
    opts = opts || {};
    const el = document.activeElement || document.body;
    const code = opts.code || (key.length === 1 && /[a-z]/i.test(key) ? 'Key' + key.toUpperCase() : key);
    const ev = new KeyboardEvent('keydown', {
      key, code, ctrlKey: !!opts.ctrl, shiftKey: !!opts.shift, altKey: !!opts.alt, bubbles: true, cancelable: true,
    });
    const notCanceled = el.dispatchEvent(ev);
    return notCanceled;
  },
  type(text) {
    const el = document.activeElement;
    for (const ch of text) {
      const go = this.key(ch);
      if (!go) continue;
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
        if (el.tagName === 'INPUT') el.value += ch; else el.value = ch;
        el.dispatchEvent(new InputEvent('input', { data: ch, inputType: 'insertText', bubbles: true }));
      }
    }
  },
  pane() { const t = __ct.activeTab; return t && t.activePane; },
  screen() {
    const v = this.pane().view.vt;
    const out = [];
    for (let y = 0; y < v.rows; y++) out.push(v.rowText(v.row(y), 0, v.cols).replace(/\s+$/, ''));
    return out.join('\n').replace(/\n+$/, '');
  },
  state() {
    const p = this.pane();
    return {
      tabs: __ct.tabs.length,
      overlay: !document.getElementById('overlay').hidden,
      pane: p && { kind: p.kind, cwd: p.cwd, alive: p.alive, status: p.status, sessionId: p.sessionId, cols: p.view.cols, rows: p.view.rows, alt: p.view.vt.isAlt, mouse: p.view.vt.modes.mouse },
      focus: document.activeElement && (document.activeElement.className || document.activeElement.tagName),
    };
  },
};
'ok';
