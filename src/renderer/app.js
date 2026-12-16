(async function () {
  'use strict';
  const api = window.ct;

  const DEFAULT_THEME = {
    background: '#181818',
    foreground: '#e6e6e6',
    cursor: '#d97757',
    cursorText: '#181818',
    selection: 'rgba(217, 119, 87, 0.38)',
    link: '#6cb6ff',
    searchMatch: 'rgba(255, 200, 0, 0.28)',
    searchCurrent: 'rgba(255, 140, 0, 0.65)',
    palette: [
      '#2a2a2a', '#ef6b73', '#8fd17f', '#e6c06b', '#62aef0', '#c98fe0', '#5fc6c9', '#d4d4d4',
      '#6b6b6b', '#ff8a92', '#aeea9c', '#ffd98a', '#8ccaff', '#e2b0f5', '#86e3e5', '#ffffff',
    ],
  };
  const STATUS_RANK = { waiting: 4, done: 3, working: 2, exited: 1, idle: 0 };

  const init = await api.init();
  const settings = init.settings;
  const theme = Object.assign({}, DEFAULT_THEME, settings.theme || {});
  if (!Array.isArray(theme.palette) || theme.palette.length < 16) theme.palette = DEFAULT_THEME.palette;
  document.documentElement.style.setProperty('--bg', theme.background);
  document.documentElement.style.setProperty('--fg', theme.foreground);
  document.documentElement.style.setProperty('--accent', theme.cursor);

  const saved = init.state || {};
  let fontSize = saved.fontSize || settings.fontSize;
  let mru = Array.isArray(saved.mru) ? saved.mru.slice(0, 12) : [];
  const tabs = [];
  let activeTab = null;
  let seq = 0;
  const byPty = new Map();
  let windowFocused = document.hasFocus();
  let dialog = null;

  const $tabs = document.getElementById('tabs');
  const $workspace = document.getElementById('workspace');
  const $empty = document.getElementById('empty');
  const $overlay = document.getElementById('overlay');

  const uid = () => Date.now().toString(36) + (++seq).toString(36);
  const baseName = p => (p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------------------------------------------------------------- panes

  function createPane(opts) {
    const pane = {
      id: uid(),
      kind: opts.kind,
      cwd: opts.cwd,
      sessionId: opts.sessionId || null,
      resumable: !!opts.sessionId,
      startedWith: null,
      startedAt: 0,
      title: '',
      status: 'idle',
      alive: false,
      ptyId: null,
      gen: 0,
      lastOutput: 0,
      tab: null,
      resizeTimer: null,
    };
    pane.el = document.createElement('div');
    pane.el.className = 'pane';
    pane.view = new TerminalView({
      theme,
      font: { family: settings.fontFamily, size: fontSize, lineHeight: settings.lineHeight },
      scrollback: settings.scrollback,
      copyOnSelect: settings.copyOnSelect,
      cwd: opts.cwd,
      home: init.home,
      api,
      onInput: (data, isResponse) => {
        if (!pane.alive) return;
        api.write(pane.ptyId, data);
        if (!isResponse) onUserInput(pane);
      },
      onResize: (cols, rows) => {
        clearTimeout(pane.resizeTimer);
        pane.resizeTimer = setTimeout(() => { if (pane.alive) api.resize(pane.ptyId, cols, rows); }, 60);
      },
      onEvent: (kind, value) => onPaneEvent(pane, kind, value),
      onAppKey: () => false,
      onDeadKey: e => onDeadKey(pane, e),
      onFocus: () => setFocusedPane(pane),
      onImagePaste: () => pasteImage(pane),
    });
    pane.el.appendChild(pane.view.el);
    pane.observer = new ResizeObserver(() => pane.view.fit());
    pane.observer.observe(pane.view.el);
    return pane;
  }

  async function startPane(pane, how) {
    how = how || {};
    pane.gen++;
    if (pane.ptyId) { byPty.delete(pane.ptyId); api.kill(pane.ptyId); }
    pane.ptyId = pane.id + '-' + pane.gen;
    byPty.set(pane.ptyId, pane);
    pane.view.setDead(false);
    pane.view.fit();
    const res = await api.spawn({
      id: pane.ptyId,
      kind: pane.kind,
      cwd: pane.cwd,
      cols: pane.view.cols,
      rows: pane.view.rows,
      resume: how.resume || null,
      continue: !!how.continue,
    });
    if (!res.ok) {
      byPty.delete(pane.ptyId);
      pane.alive = false;
      pane.view.notice('Could not start: ' + res.error + '\nPress Enter to try again, or Esc to close this pane.');
      pane.view.setDead(true);
      setStatus(pane, 'exited');
      return;
    }
    if (res.cwd && res.cwd !== pane.cwd) {
      pane.view.notice('Folder ' + pane.cwd + ' was not found; started in ' + res.cwd + '.');
      pane.cwd = res.cwd;
      pane.view.cwd = res.cwd;
    }
    pane.alive = true;
    pane.lastOutput = Date.now();
    pane.startedWith = how;
    pane.startedAt = Date.now();
    setStatus(pane, 'idle');
    // The pane may have been resized while the process was starting.
    api.resize(pane.ptyId, pane.view.cols, pane.view.rows);
  }

  function onUserInput(pane) {
    if (pane.status === 'waiting') setStatus(pane, 'working');
    else if (pane.status === 'done') setStatus(pane, 'idle');
  }

  function onDeadKey(pane, e) {
    if (e.key === 'Enter') startPane(pane);
    else if ((e.key === 'r' || e.key === 'R') && pane.kind === 'claude' && pane.sessionId && pane.resumable) startPane(pane, { resume: pane.sessionId });
    else if (e.key === 'Escape') closePane(pane, true);
  }

  function onPaneEvent(pane, kind, value) {
    switch (kind) {
      case 'title':
        pane.title = value;
        renderTabs();
        break;
      case 'bell':
        if (!isSeen(pane) && pane.kind === 'shell') setStatus(pane, 'done');
        break;
      case 'notify':
        if (!isSeen(pane)) toast(pane, value.title || baseName(pane.cwd), value.body || '');
        break;
      case 'progress':
        if (pane.kind === 'shell') {
          if (value.state === 1 || value.state === 3) setStatus(pane, 'working');
          else if (value.state === 0 && pane.status === 'working') setStatus(pane, 'done');
        }
        break;
      case 'cwd':
        break;
    }
  }

  function isSeen(pane) {
    return windowFocused && document.visibilityState === 'visible' && pane.tab === activeTab;
  }

  function setStatus(pane, status, message) {
    const prev = pane.status;
    if (prev === status) return;
    pane.status = status;
    if ((status === 'waiting' || status === 'done') && pane.alive) {
      if (isSeen(pane)) {
        if (status === 'done') pane.status = 'idle';
      } else {
        const where = baseName(pane.cwd);
        if (status === 'waiting') toast(pane, where + ' — Claude needs you', message || 'Waiting for your input');
        else if (pane.kind === 'claude') toast(pane, where + ' — Claude finished', pane.title ? cleanTitle(pane.title) : 'Ready for your next message');
        api.attention(true);
      }
    }
    renderTabs();
    updateWindowTitle();
  }

  function cleanTitle(t) { return t.replace(/^[^\p{L}\p{N}]+\s*/u, '').trim() || t; }

  function toast(pane, title, body) {
    api.notify({ title, body, paneId: pane.id });
  }

  function handleHook(pane, p) {
    if (p.session_id && p.session_id !== pane.sessionId) {
      pane.sessionId = p.session_id;
      pane.resumable = false;
    }
    switch (p.hook_event_name) {
      case 'SessionStart':
        // Claude only stores a conversation once it has a message, so a fresh empty session can't be resumed yet.
        if (p.source === 'resume' || p.source === 'compact') { pane.resumable = true; saveState(); }
        if (pane.status !== 'working') setStatus(pane, 'idle');
        break;
      case 'UserPromptSubmit':
        if (!pane.resumable) { pane.resumable = true; saveState(); }
        setStatus(pane, 'working');
        break;
      case 'Notification': {
        const msg = p.message || 'Claude needs your attention';
        const idle = p.notification_type === 'idle_prompt' || /waiting for your input/i.test(msg);
        if (idle) { if (pane.status === 'working') setStatus(pane, 'done'); }
        else setStatus(pane, 'waiting', msg);
        break;
      }
      case 'Stop':
        setStatus(pane, 'done');
        break;
      case 'SessionEnd':
        setStatus(pane, 'idle');
        break;
    }
  }

  async function pasteImage(pane) {
    const file = await api.clipSaveImage();
    if (file) pane.view.pastePaths([file]);
  }

  // A repaint is asked for when the screen looks wrong, so the pane's recent output and screen are saved first for diagnosis.
  async function repaint(pane) {
    pane.view.schedule(true);
    if (!pane.alive) return;
    const vt = pane.view.vt;
    const screen = [];
    for (let y = 0; y < vt.rows; y++) screen.push(vt.rowText(vt.row(y), 0, vt.cols));
    try { await api.capture(pane.ptyId, screen); } catch { }
    if (!pane.alive) return;
    const { cols, rows } = pane.view;
    api.resize(pane.ptyId, Math.max(2, cols - 1), rows);
    setTimeout(() => api.resize(pane.ptyId, cols, rows), 80);
  }

  // ---------------------------------------------------------------- tabs and layout

  function createTab(paneSpecs, sizes, activeIndex) {
    const tab = { id: uid(), panes: [], sizes: [], el: document.createElement('div'), activePane: null };
    tab.el.className = 'tabview';
    $workspace.appendChild(tab.el);
    tabs.push(tab);
    for (const spec of paneSpecs) {
      const pane = createPane(spec);
      pane.tab = tab;
      tab.panes.push(pane);
    }
    tab.sizes = Array.isArray(sizes) && sizes.length === tab.panes.length ? sizes.slice() : tab.panes.map(() => 1 / tab.panes.length);
    tab.activePane = tab.panes[Math.max(0, Math.min(tab.panes.length - 1, activeIndex | 0))];
    layoutTab(tab);
    return tab;
  }

  function layoutTab(tab) {
    tab.el.textContent = '';
    const multi = tab.panes.length > 1;
    tab.panes.forEach((pane, i) => {
      if (i > 0) tab.el.appendChild(makeDivider(tab, i));
      pane.el.style.flex = tab.sizes[i] + ' 1 0';
      pane.el.classList.toggle('multi', multi);
      pane.el.classList.toggle('focused', pane === tab.activePane);
      tab.el.appendChild(pane.el);
    });
  }

  function makeDivider(tab, i) {
    const d = document.createElement('div');
    d.className = 'divider';
    d.addEventListener('mousedown', e => {
      e.preventDefault();
      d.classList.add('dragging');
      const total = tab.el.clientWidth;
      const startX = e.clientX;
      const a = tab.sizes[i - 1], b = tab.sizes[i];
      const sum = tab.sizes.reduce((s, v) => s + v, 0);
      const move = ev => {
        const delta = ((ev.clientX - startX) / total) * sum;
        const min = (80 / total) * sum;
        const na = Math.max(min, Math.min(a + b - min, a + delta));
        tab.sizes[i - 1] = na;
        tab.sizes[i] = a + b - na;
        tab.panes[i - 1].el.style.flex = tab.sizes[i - 1] + ' 1 0';
        tab.panes[i].el.style.flex = tab.sizes[i] + ' 1 0';
      };
      const up = () => {
        d.classList.remove('dragging');
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        saveState();
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    return d;
  }

  function activateTab(tab) {
    if (!tab) return;
    activeTab = tab;
    for (const t of tabs) {
      const on = t === tab;
      t.el.classList.toggle('active', on);
      for (const p of t.panes) p.view.setVisible(on);
    }
    for (const p of tab.panes) if (p.status === 'done' && windowFocused) setStatus(p, 'idle');
    if (tab.activePane) tab.activePane.view.focus();
    renderTabs();
    updateWindowTitle();
    saveState();
  }

  function setFocusedPane(pane) {
    const tab = pane.tab;
    if (!tab) return;
    if (tab.activePane !== pane) {
      tab.activePane = pane;
      for (const p of tab.panes) p.el.classList.toggle('focused', p === pane);
      saveState();
    }
    if (pane.status === 'done') setStatus(pane, 'idle');
  }

  function tabStatus(tab) {
    let best = 'idle';
    for (const p of tab.panes) if (STATUS_RANK[p.status] > STATUS_RANK[best]) best = p.status;
    return best;
  }

  function renderTabs() {
    $tabs.textContent = '';
    tabs.forEach((tab, i) => {
      const main = tab.activePane || tab.panes[0];
      const el = document.createElement('div');
      el.className = 'tab' + (tab === activeTab ? ' active' : '');
      el.setAttribute('role', 'tab');
      const tips = tab.panes.map(p => (p.kind === 'claude' ? 'Claude' : 'Shell') + ' — ' + p.cwd + (p.title ? '\n' + p.title : '')).join('\n\n');
      el.title = tips + (i < 9 ? '\n\nCtrl+' + (i + 1) : '');
      const claude = main.kind === 'claude';
      el.innerHTML =
        '<span class="dot ' + tabStatus(tab) + '"></span>' +
        '<span class="kind ' + (claude ? 'claude' : 'shell') + '">' + (claude ? '✻' : '›') + '</span>' +
        '<span class="label">' + esc(baseName(main.cwd)) + '</span>' +
        (tab.panes.length > 1 ? '<span class="count">' + tab.panes.length + '</span>' : '') +
        '<span class="close" title="Close tab (Ctrl+Shift+W closes a pane)">✕</span>';
      el.addEventListener('mousedown', e => {
        if (e.button === 1) { e.preventDefault(); closeTab(tab); return; }
        if (e.button === 0 && !e.target.classList.contains('close')) activateTab(tab);
      });
      el.querySelector('.close').addEventListener('click', e => { e.stopPropagation(); closeTab(tab); });
      $tabs.appendChild(el);
      if (tab === activeTab) requestAnimationFrame(() => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    });
    $empty.classList.toggle('show', tabs.length === 0);
    const busy = tabs.reduce((n, t) => n + t.panes.filter(p => p.alive && p.status === 'working').length, 0);
    api.setBusy(busy);
  }

  function updateWindowTitle() {
    const waiting = tabs.reduce((n, t) => n + t.panes.filter(p => p.status === 'waiting').length, 0);
    const name = activeTab ? baseName((activeTab.activePane || activeTab.panes[0]).cwd) + ' — Claude Terminal' : 'Claude Terminal';
    api.setTitle((waiting ? '(' + waiting + ' waiting) ' : '') + name);
  }

  function openTab(kind, cwd, how) {
    rememberFolder(cwd);
    const tab = createTab([{ kind, cwd }], null, 0);
    activateTab(tab);
    startPane(tab.panes[0], how);
    saveState();
  }

  function splitPane(kind) {
    const tab = activeTab;
    if (!tab) return;
    const ref = tab.activePane || tab.panes[0];
    const idx = tab.panes.indexOf(ref);
    const pane = createPane({ kind, cwd: ref.cwd });
    pane.tab = tab;
    tab.panes.splice(idx + 1, 0, pane);
    const half = tab.sizes[idx] / 2;
    tab.sizes.splice(idx, 1, half, half);
    tab.activePane = pane;
    layoutTab(tab);
    pane.view.setVisible(true);
    requestAnimationFrame(() => {
      for (const p of tab.panes) p.view.fit();
      startPane(pane);
      pane.view.focus();
    });
    renderTabs();
    saveState();
  }

  function closePane(pane, force) {
    const tab = pane.tab;
    if (!tab) return;
    if (!force && pane.alive && pane.status === 'working' && !confirm('Claude is still working in this pane. Close it?')) return;
    if (pane.ptyId) { byPty.delete(pane.ptyId); if (pane.alive) api.kill(pane.ptyId); }
    pane.alive = false;
    pane.observer.disconnect();
    pane.view.dispose();
    const idx = tab.panes.indexOf(pane);
    tab.panes.splice(idx, 1);
    const removed = tab.sizes.splice(idx, 1)[0];
    if (!tab.panes.length) { removeTab(tab); return; }
    tab.sizes[Math.max(0, idx - 1)] += removed;
    if (tab.activePane === pane) tab.activePane = tab.panes[Math.max(0, idx - 1)];
    layoutTab(tab);
    if (tab === activeTab) tab.activePane.view.focus();
    renderTabs();
    saveState();
  }

  function closeTab(tab) {
    const working = tab.panes.filter(p => p.alive && p.status === 'working').length;
    if (working && !confirm('Claude is still working in this tab. Close it?')) return;
    for (const p of tab.panes.slice()) {
      if (p.ptyId) { byPty.delete(p.ptyId); if (p.alive) api.kill(p.ptyId); }
      p.alive = false;
      p.observer.disconnect();
      p.view.dispose();
    }
    tab.panes = [];
    removeTab(tab);
  }

  function removeTab(tab) {
    const idx = tabs.indexOf(tab);
    tabs.splice(idx, 1);
    tab.el.remove();
    if (activeTab === tab) {
      activeTab = null;
      if (tabs.length) activateTab(tabs[Math.min(idx, tabs.length - 1)]);
    }
    renderTabs();
    updateWindowTitle();
    saveState();
  }

  function rememberFolder(dir) {
    if (!dir) return;
    mru = [dir, ...mru.filter(d => d.toLowerCase() !== dir.toLowerCase())].slice(0, 12);
  }

  function setFontSize(size) {
    fontSize = Math.max(8, Math.min(32, size));
    for (const t of tabs) for (const p of t.panes) p.view.setFont(fontSize);
    saveState();
  }

  let saveTimer = null;
  function saveState() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      api.saveState({
        version: 1,
        fontSize,
        mru,
        activeTab: tabs.indexOf(activeTab),
        tabs: tabs.map(t => ({
          panes: t.panes.map(p => ({ kind: p.kind, cwd: p.cwd, sessionId: p.resumable ? p.sessionId : null })),
          sizes: t.sizes,
          active: t.panes.indexOf(t.activePane),
        })),
      });
    }, 150);
  }

  // ---------------------------------------------------------------- dialogs

  function closeDialog() {
    if (!dialog) return;
    dialog = null;
    $overlay.hidden = true;
    $overlay.textContent = '';
    if (activeTab && activeTab.activePane) activeTab.activePane.view.focus();
  }

  $overlay.addEventListener('mousedown', e => { if (e.target === $overlay) closeDialog(); });

  async function showNewTab() {
    if (dialog) closeDialog();
    dialog = { kind: 'new' };
    $overlay.hidden = false;
    $overlay.innerHTML =
      '<div class="modal" role="dialog" aria-label="Open a project">' +
      '<h2>Open a project</h2>' +
      (init.claudeFound ? '' : '<div class="warn">Claude Code was not found on PATH. Set "claudeCommand" in settings, or open a shell.</div>') +
      '<input class="search" placeholder="Search folders…" spellcheck="false">' +
      '<div class="list"></div>' +
      '<div class="footer"><span class="hints"><kbd>Enter</kbd> Claude &nbsp; <kbd>Shift</kbd>+<kbd>Enter</kbd> continue last &nbsp; <kbd>Ctrl</kbd>+<kbd>Enter</kbd> shell</span>' +
      '<button class="add-root" title="Add a folder whose subfolders are listed here">Add parent folder…</button>' +
      '<button class="browse" title="Open any folder once">Browse…</button></div></div>';
    const input = $overlay.querySelector('.search');
    const list = $overlay.querySelector('.list');
    const extra = [];
    let items = [];
    let sel = 0;
    let projects = [];
    let roots = [];
    const load = async () => {
      const res = await api.listProjects();
      settings.projectRoots = res.roots;
      roots = res.roots.map(p => ({ name: baseName(p), path: p, root: true }));
      projects = res.projects;
    };
    await load();

    const warn = msg => {
      let el = $overlay.querySelector('.warn.roots');
      if (!el) { el = document.createElement('div'); el.className = 'warn roots'; input.before(el); }
      el.textContent = msg;
    };
    const saveRoots = async (next, focusPath) => {
      const res = await api.setProjectRoots(next);
      if (!dialog) return;
      if (res.error) { warn(res.error); return; }
      await load();
      if (!dialog) return;
      input.value = '';
      build();
      if (focusPath) sel = Math.max(0, items.findIndex(it => it.path.toLowerCase() === focusPath.toLowerCase()));
      mark();
      input.focus();
    };

    const build = () => {
      const q = input.value.trim().toLowerCase();
      const seen = new Set();
      const unique = list => list.filter(p => !seen.has(p.path.toLowerCase()) && (seen.add(p.path.toLowerCase()), true));
      const match = it => !q || fuzzy(q, it.name.toLowerCase()) || it.path.toLowerCase().includes(q);
      const score = it => (it.name.toLowerCase().startsWith(q) ? 0 : it.name.toLowerCase().includes(q) ? 1 : 2);
      const rootGroup = unique(roots);
      const groups = [
        ['Recent', unique(mru.map(p => ({ name: baseName(p), path: p }))).filter(match)],
        [roots.length > 1 ? 'Parent folders' : 'Parent folder', rootGroup.filter(match)],
        ['Projects', unique(extra.concat(projects)).filter(match)],
      ];
      if (q) groups[2][1].sort((a, b) => score(a) - score(b));
      const starts = new Map();
      items = [];
      for (const [label, group] of groups) {
        if (!group.length) continue;
        starts.set(items.length, label);
        items = items.concat(group);
      }
      sel = Math.min(sel, Math.max(0, items.length - 1));
      list.textContent = '';
      if (!items.length) { list.innerHTML = '<div class="empty-list">No matching folders. Use Browse… to pick one.</div>'; return; }
      items.forEach((it, i) => {
        if (starts.has(i)) list.insertAdjacentHTML('beforeend', '<div class="section">' + starts.get(i) + '</div>');
        const row = document.createElement('div');
        row.className = 'item' + (i === sel ? ' sel' : '');
        row.innerHTML = '<span class="name">' + esc(it.name) + '</span><span class="path">' + esc(it.path) + '</span>' +
          '<span class="actions"><button class="primary" data-a="claude">Claude</button><button data-a="continue">Continue</button><button data-a="shell">Shell</button>' +
          (it.root ? '<button class="remove" data-a="remove" title="Remove from parent folders">✕</button>' : '') + '</span>';
        row.addEventListener('mousemove', () => { if (sel !== i) { sel = i; mark(); } });
        row.addEventListener('click', e => {
          const a = e.target.dataset && e.target.dataset.a;
          if (a === 'remove') {
            e.stopPropagation();
            saveRoots((settings.projectRoots || []).filter(r => r.toLowerCase() !== it.path.toLowerCase()));
            return;
          }
          choose(it, a || 'claude');
        });
        list.appendChild(row);
      });
    };
    const mark = () => {
      list.querySelectorAll('.item').forEach((el, i) => el.classList.toggle('sel', i === sel));
      const el = list.querySelectorAll('.item')[sel];
      if (el) el.scrollIntoView({ block: 'nearest' });
    };
    const choose = (it, action) => {
      closeDialog();
      if (action === 'shell') openTab('shell', it.path);
      else openTab('claude', it.path, action === 'continue' ? { continue: true } : null);
    };
    input.addEventListener('input', () => { sel = 0; build(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); mark(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); }
      else if (e.key === 'PageDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 8); mark(); }
      else if (e.key === 'PageUp') { e.preventDefault(); sel = Math.max(0, sel - 8); mark(); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        const it = items[sel];
        if (it) choose(it, e.ctrlKey ? 'shell' : e.shiftKey ? 'continue' : 'claude');
      } else if (e.key === 'Escape') { e.preventDefault(); closeDialog(); }
    });
    $overlay.querySelector('.add-root').addEventListener('click', async () => {
      const dir = await api.pickFolder((settings.projectRoots || [])[0]);
      if (!dir || !dialog) return;
      await saveRoots((settings.projectRoots || []).concat(dir), dir);
    });
    $overlay.querySelector('.browse').addEventListener('click', async () => {
      const dir = await api.pickFolder(mru[0] || (settings.projectRoots || [])[0]);
      if (!dir || !dialog) return;
      extra.unshift({ name: baseName(dir), path: dir });
      input.value = '';
      build();
      sel = Math.max(0, items.findIndex(it => it.path.toLowerCase() === dir.toLowerCase()));
      mark();
      input.focus();
    });
    build();
    input.focus();
  }

  function fuzzy(q, s) {
    let i = 0;
    for (const c of s) if (c === q[i]) i++;
    return i === q.length;
  }

  function showHelp() {
    if (dialog) closeDialog();
    dialog = { kind: 'help' };
    const rows = [
      ['h', 'Tabs and panes'],
      ['Ctrl+Shift+T', 'Open a project in a new tab'],
      ['Ctrl+Shift+E', 'Split: new Claude pane in this folder'],
      ['Ctrl+Shift+D', 'Split: new shell pane in this folder'],
      ['Ctrl+Shift+W', 'Close pane'],
      ['Ctrl+Tab / Ctrl+Shift+Tab', 'Next / previous tab'],
      ['Ctrl+1 … Ctrl+9', 'Go to tab (9 = last)'],
      ['Ctrl+Alt+← / →', 'Focus pane to the left / right'],
      ['h', 'Terminal'],
      ['Ctrl+C / Ctrl+Shift+C', 'Copy selection (Ctrl+C sends interrupt when nothing is selected)'],
      ['Ctrl+V / Ctrl+Shift+V', 'Paste text; an image on the clipboard is pasted as a file path'],
      ['Win+V', 'Paste from the Windows clipboard history'],
      ['Shift+arrows / Home / End', 'Select text you are typing (add Ctrl for whole words, or to the start / end)'],
      ['Ctrl+A', 'Select everything you have typed (Home goes to the start of the line)'],
      ['Ctrl+X', 'Cut the selected text in Claude’s prompt'],
      ['Right click', 'Copy selection, or paste'],
      ['Shift+drag', 'Select text while Claude uses the mouse'],
      ['Ctrl+click', 'Open file path (in VS Code) or link'],
      ['Ctrl+Shift+F', 'Find'],
      ['Ctrl+Shift+L', 'Repaint (fixes a garbled screen)'],
      ['Ctrl+Shift+R', 'Restart pane (Claude resumes its conversation)'],
      ['Shift+PgUp / PgDn', 'Scroll'],
      ['Ctrl+= / Ctrl+- / Ctrl+0', 'Font size'],
      ['h', 'Claude'],
      ['Shift+Enter', 'New line in the prompt'],
      ['Tab dots', 'blue: working · amber: needs you · green: finished'],
      ['Ctrl+,', 'Open settings file (restart to apply)'],
    ];
    $overlay.hidden = false;
    $overlay.innerHTML = '<div class="modal" role="dialog" aria-label="Keyboard shortcuts"><h2>Keyboard shortcuts</h2><div class="help">' +
      rows.map(r => r[0] === 'h' ? '<div class="h">' + esc(r[1]) + '</div>' : '<div class="k">' + r[0].split(' ').map(p => /^[\w+=,\-←→…]+$/.test(p) && p !== '/' && p !== '…' ? '<kbd>' + esc(p) + '</kbd>' : esc(p)).join(' ') + '</div><div class="d">' + esc(r[1]) + '</div>').join('') +
      '</div><div class="footer"><span class="hints">Settings: ' + esc(init.settingsFile) + '</span><button class="ok">Close</button></div></div>';
    $overlay.querySelector('.ok').addEventListener('click', closeDialog);
    $overlay.querySelector('.ok').focus();
  }

  // ---------------------------------------------------------------- keyboard

  function focusPaneOffset(dir) {
    const tab = activeTab;
    if (!tab || tab.panes.length < 2) return;
    const i = tab.panes.indexOf(tab.activePane);
    const next = tab.panes[Math.max(0, Math.min(tab.panes.length - 1, i + dir))];
    next.view.focus();
  }

  window.addEventListener('keydown', e => {
    if (dialog) {
      if (e.key === 'Escape' || (e.key === 'F1' && dialog.kind === 'help')) { e.preventDefault(); closeDialog(); }
      return;
    }
    const altGraph = e.getModifierState && e.getModifierState('AltGraph');
    if (altGraph) return;
    const ctrl = e.ctrlKey, shift = e.shiftKey, alt = e.altKey;
    const pane = activeTab && activeTab.activePane;
    let handled = true;
    if (ctrl && shift && !alt && e.code === 'KeyT') showNewTab();
    else if (ctrl && shift && !alt && e.code === 'KeyW') { if (pane) closePane(pane); }
    else if (ctrl && shift && !alt && e.code === 'KeyD') splitPane('shell');
    else if (ctrl && shift && !alt && e.code === 'KeyE') splitPane('claude');
    else if (ctrl && shift && !alt && e.code === 'KeyF') { if (pane) pane.view.openSearch(); }
    else if (ctrl && shift && !alt && e.code === 'KeyL') { if (pane) repaint(pane); }
    else if (ctrl && shift && !alt && e.code === 'KeyR') { if (pane) startPane(pane, pane.kind === 'claude' && pane.sessionId && pane.resumable ? { resume: pane.sessionId } : null); }
    else if (ctrl && !alt && e.key === 'Tab') {
      if (tabs.length > 1) activateTab(tabs[(tabs.indexOf(activeTab) + (shift ? -1 : 1) + tabs.length) % tabs.length]);
    }
    else if (ctrl && !shift && !alt && /^Digit[1-9]$/.test(e.code)) {
      const n = +e.code.slice(5);
      const t = n === 9 ? tabs[tabs.length - 1] : tabs[n - 1];
      if (t) activateTab(t);
    }
    else if (ctrl && alt && !shift && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) focusPaneOffset(e.key === 'ArrowLeft' ? -1 : 1);
    else if (ctrl && !shift && !alt && (e.key === '=' || e.key === '+')) setFontSize(fontSize + 1);
    else if (ctrl && !shift && !alt && e.key === '-') setFontSize(fontSize - 1);
    else if (ctrl && !shift && !alt && e.key === '0') setFontSize(settings.fontSize);
    else if (ctrl && !shift && !alt && e.code === 'Comma') api.openSettings();
    else if (!ctrl && !shift && !alt && e.key === 'F1') showHelp();
    else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  window.addEventListener('wheel', e => {
    if (e.ctrlKey && !dialog) {
      e.preventDefault();
      setFontSize(fontSize + (e.deltaY < 0 ? 1 : -1));
    }
  }, { passive: false });

  const $update = document.getElementById('update-btn');
  function showUpdate(info) {
    if (!info) return;
    const n = info.count === 1 ? '1 new change' : info.count + ' new changes';
    $update.title = n + ':\n' + info.subjects.map(s => '• ' + s).join('\n') +
      (info.count > info.subjects.length ? '\n…' : '') + '\n\nRestart to apply. Tabs and Claude conversations come back.';
    $update.hidden = false;
  }
  $update.addEventListener('click', () => api.restartForUpdate());
  showUpdate(init.update);
  api.on('update', showUpdate);

  document.getElementById('add-tab').addEventListener('click', showNewTab);
  document.getElementById('help-btn').addEventListener('click', showHelp);
  document.getElementById('settings-btn').addEventListener('click', () => api.openSettings());
  $empty.addEventListener('click', showNewTab);

  // ---------------------------------------------------------------- events from main

  api.on('pty:data', (ptyId, data) => {
    const pane = byPty.get(ptyId);
    if (pane) {
      pane.view.write(data);
      pane.lastOutput = Date.now();
    }
    api.ack(ptyId, data.length);
  });

  api.on('pty:exit', (ptyId, code, err) => {
    const pane = byPty.get(ptyId);
    if (!pane) return;
    byPty.delete(ptyId);
    pane.alive = false;
    if (pane.kind === 'claude' && pane.startedWith && pane.startedWith.resume && code !== 0 && Date.now() - pane.startedAt < 15000) {
      pane.view.notice('The previous conversation could not be resumed. Starting a new session.');
      pane.sessionId = null;
      pane.resumable = false;
      saveState();
      startPane(pane);
      return;
    }
    const hints = ['Enter: start again'];
    if (pane.kind === 'claude' && pane.sessionId && pane.resumable) hints.push('R: resume the conversation');
    hints.push('Esc: close pane');
    const why = err || '[Process exited with code ' + code + ']';
    pane.view.notice(why + '\n' + hints.join(' · '));
    pane.view.setDead(true);
    setStatus(pane, 'exited');
  });

  api.on('hook', (ptyId, payload) => {
    const pane = byPty.get(ptyId);
    if (pane) handleHook(pane, payload || {});
  });

  api.on('focus-pane', paneId => {
    for (const t of tabs) {
      const p = t.panes.find(x => x.id === paneId);
      if (p) { activateTab(t); setFocusedPane(p); p.view.focus(); return; }
    }
  });

  api.on('open-folder', dir => openTab('claude', dir));

  api.on('win:focus', focused => {
    windowFocused = focused;
    if (focused) {
      api.attention(false);
      if (activeTab) {
        for (const p of activeTab.panes) if (p.status === 'done') setStatus(p, 'idle');
        if (activeTab.activePane && !dialog) activeTab.activePane.view.focus();
      }
    }
  });

  // Claude was interrupted (Esc) or crashed mid-turn: no Stop hook comes, but output goes quiet.
  setInterval(() => {
    const now = Date.now();
    for (const t of tabs) for (const p of t.panes) {
      if (p.alive && p.status === 'working' && now - p.lastOutput > 30000) setStatus(p, 'idle');
    }
  }, 5000);

  // ---------------------------------------------------------------- startup

  window.__ct = { tabs, get activeTab() { return activeTab; }, openTab, splitPane, closePane, showNewTab, setStatus, handleHook };

  await document.fonts.ready;
  const savedTabs = Array.isArray(saved.tabs) ? saved.tabs.filter(t => Array.isArray(t.panes) && t.panes.length) : [];
  for (const st of savedTabs) {
    const specs = st.panes
      .filter(p => p && (p.kind === 'claude' || p.kind === 'shell') && typeof p.cwd === 'string')
      .map(p => ({ kind: p.kind, cwd: p.cwd, sessionId: p.sessionId }));
    if (specs.length) createTab(specs, st.sizes, st.active);
  }
  renderTabs();
  if (tabs.length) {
    activateTab(tabs[Math.max(0, Math.min(tabs.length - 1, saved.activeTab | 0))]);
    requestAnimationFrame(() => {
      for (const t of tabs) for (const p of t.panes) {
        p.view.fit();
        startPane(p, p.kind === 'claude' && p.sessionId ? { resume: p.sessionId } : null);
      }
    });
  } else {
    showNewTab();
  }
})();
