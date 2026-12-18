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
      tool: opts.tool || null,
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
      tool: pane.tool && pane.tool.id,
      toolValues: pane.tool && pane.tool.values,
      cwd: pane.cwd,
      cols: pane.view.cols,
      rows: pane.view.rows,
      resume: how.resume || null,
      continue: !!how.continue,
    });
    if (!res.ok) {
      byPty.delete(pane.ptyId);
      pane.alive = false;
      pane.view.notice('Could not start: ' + res.error + '\nPress ' + (pane.kind === 'tool' ? 'R' : 'Enter') + ' to try again, or Esc to close this pane.');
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
    setStatus(pane, pane.kind === 'tool' ? 'working' : 'idle');
    // The pane may have been resized while the process was starting.
    api.resize(pane.ptyId, pane.view.cols, pane.view.rows);
  }

  function onUserInput(pane) {
    if (pane.status === 'waiting') setStatus(pane, 'working');
    else if (pane.status === 'done') setStatus(pane, 'idle');
  }

  async function restartPane(pane) {
    if (pane.kind === 'tool') {
      const tool = (await api.listTools()).tools.find(t => t.id === pane.tool.id);
      if (tool && !tool.error) {
        askTool(tool, pane.tool.values, values => { pane.tool.values = values; startPane(pane); });
        return;
      }
    }
    startPane(pane, pane.kind === 'claude' && pane.sessionId && pane.resumable ? { resume: pane.sessionId } : null);
  }

  function onDeadKey(pane, e) {
    const r = e.key === 'r' || e.key === 'R';
    // A stray Enter must not run a finished tool again.
    if (pane.kind === 'tool') { if (r) restartPane(pane); else if (e.key === 'Escape') closePane(pane, true); return; }
    if (e.key === 'Enter') startPane(pane);
    else if (r && pane.kind === 'claude' && pane.sessionId && pane.resumable) startPane(pane, { resume: pane.sessionId });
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

  function paneName(pane) { return pane.tool ? pane.tool.name : baseName(pane.cwd); }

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
      const tips = tab.panes.map(p => (p.kind === 'claude' ? 'Claude' : p.tool ? p.tool.name : 'Shell') + ' — ' + p.cwd + (p.title ? '\n' + p.title : '')).join('\n\n');
      el.title = tips + (i < 9 ? '\n\nCtrl+' + (i + 1) : '');
      const icon = { claude: '✻', tool: '⚒' }[main.kind] || '›';
      el.innerHTML =
        '<span class="dot ' + tabStatus(tab) + '"></span>' +
        '<span class="kind ' + main.kind + '">' + icon + '</span>' +
        '<span class="label">' + esc(paneName(main)) + '</span>' +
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
    const name = activeTab ? paneName(activeTab.activePane || activeTab.panes[0]) + ' — Klådan' : 'Klådan';
    api.setTitle((waiting ? '(' + waiting + ' waiting) ' : '') + name);
  }

  function openTab(kind, cwd, how) {
    rememberFolder(cwd);
    const tab = createTab([{ kind, cwd }], null, 0);
    activateTab(tab);
    startPane(tab.panes[0], how);
    saveState();
  }

  function runTool(tool, values) {
    const from = activeTab && activeTab.activePane;
    const tab = createTab([{ kind: 'tool', tool: { id: tool.id, name: tool.name, values }, cwd: from ? from.cwd : init.home }], null, 0);
    activateTab(tab);
    startPane(tab.panes[0]);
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
    if (!force && pane.alive && pane.status === 'working' && !confirm((pane.tool ? pane.tool.name : 'Claude') + ' is still working in this pane. Close it?')) return;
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
    const working = tab.panes.find(p => p.alive && p.status === 'working');
    if (working && !confirm((working.tool ? working.tool.name : 'Claude') + ' is still working in this tab. Close it?')) return;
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
      // Saved panes start again at the next launch, which must never run a tool by itself.
      const keep = tabs.map(t => ({ t, panes: t.panes.filter(p => p.kind !== 'tool') })).filter(k => k.panes.length);
      api.saveState({
        version: 1,
        fontSize,
        mru,
        activeTab: keep.findIndex(k => k.t === activeTab),
        tabs: keep.map(({ t, panes }) => ({
          panes: panes.map(p => ({ kind: p.kind, cwd: p.cwd, sessionId: p.resumable ? p.sessionId : null })),
          sizes: panes.map(p => t.sizes[t.panes.indexOf(p)]),
          active: panes.indexOf(t.activePane),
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

  const LIST_STEPS = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 };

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
      const step = LIST_STEPS[e.key];
      if (step) { e.preventDefault(); sel = Math.max(0, Math.min(items.length - 1, sel + step)); mark(); }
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

  // Shows the tool's options and warning as a form, then calls run with the chosen values. A tool with neither runs at once.
  function askTool(tool, values, run) {
    if (!tool.options.length && !tool.warning) { run({}); return; }
    if (dialog) closeDialog();
    dialog = { kind: 'tool' };
    const field = (o, i) => {
      const value = values && values[o.name] !== undefined ? values[o.name] : o.default;
      const id = 'tool-option-' + i;
      const label = '<label for="' + id + '">' + esc(o.label) + '</label>';
      const help = o.description ? '<div class="about">' + esc(o.description) + '</div>' : '';
      if (o.type === 'checkbox') return '<div class="field check"><input type="checkbox" id="' + id + '"' + (value ? ' checked' : '') + '><div>' + label + help + '</div></div>';
      if (o.type === 'choice') {
        // A value from an earlier run may have been removed from the tool since.
        const picked = o.choices.includes(value) ? value : o.default;
        return '<div class="field" role="radiogroup" aria-labelledby="' + id + '"><span id="' + id + '">' + esc(o.label) + '</span><div class="choices">' +
          o.choices.map(c => '<label><input type="radio" name="' + id + '" value="' + esc(c) + '"' + (c === picked ? ' checked' : '') + '>' + esc(c) + '</label>').join('') +
          '</div>' + help + '</div>';
      }
      return '<div class="field">' + label + '<input type="text" id="' + id + '" spellcheck="false" value="' + esc(value) + '">' + help + '</div>';
    };
    $overlay.hidden = false;
    $overlay.innerHTML =
      '<form class="modal tool-form" role="dialog" aria-label="' + esc(tool.name) + '">' +
      '<h2>' + esc(tool.name) + '</h2>' +
      (tool.description ? '<div class="about intro">' + esc(tool.description) + '</div>' : '') +
      (tool.warning ? '<div class="warn">' + esc(tool.warning) + '</div>' : '') +
      (tool.options.length ? '<div class="fields">' + tool.options.map(field).join('') + '</div>' : '') +
      '<div class="footer"><span class="hints">' + (tool.options.some(o => o.type === 'checkbox') ? '<kbd>Space</kbd> select &nbsp; ' : '') + (tool.options.length ? '<kbd>↑</kbd> <kbd>↓</kbd> move &nbsp; <kbd>Enter</kbd> run' : '') + '</span><button type="button" class="cancel">Cancel</button><button class="primary">Run</button></div></form>';
    const form = $overlay.querySelector('form');
    form.addEventListener('submit', e => {
      e.preventDefault();
      const chosen = {};
      tool.options.forEach((o, i) => {
        const id = 'tool-option-' + i;
        const el = o.type === 'choice' ? form.querySelector('input[name="' + id + '"]:checked') : document.getElementById(id);
        chosen[o.name] = o.type === 'checkbox' ? el.checked : el.value;
      });
      closeDialog();
      run(chosen);
    });
    const cancel = form.querySelector('.cancel');
    const runButton = form.querySelector('.primary');
    cancel.addEventListener('click', closeDialog);
    // A choice is one stop, at its picked value.
    const findStops = () => [...form.querySelectorAll('.fields input:not([type="radio"]), .fields input:checked[type="radio"]'), runButton];
    form.addEventListener('keydown', e => {
      const stops = findStops();
      const at = stops.indexOf(e.target);
      if (e.key === 'Enter' && (e.repeat || (tool.warning && at >= 0 && e.target !== runButton))) {
        // With a warning, Enter only moves on to Run, so a double Enter after picking the tool does not start it.
        e.preventDefault();
        if (!e.repeat) runButton.focus();
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && at >= 0 && e.target.type !== 'radio') {
        // In a choice the arrows pick a value, which the browser does itself.
        e.preventDefault();
        const next = stops[at + (e.key === 'ArrowDown' ? 1 : -1)];
        if (next) next.focus();
      }
    });
    (tool.options.length ? findStops()[0] : cancel).focus();
  }

  async function showTools() {
    if (dialog) closeDialog();
    const own = dialog = { kind: 'tools' };
    const { folder, tools } = await api.listTools();
    if (dialog !== own) return;
    $overlay.hidden = false;
    $overlay.innerHTML =
      '<div class="modal" role="dialog" aria-label="Tools">' +
      '<h2>Tools</h2>' +
      '<input class="search" placeholder="Search tools, or type a name to create one…" spellcheck="false">' +
      '<div class="list"></div>' +
      '<div class="footer"><span class="hints"><kbd>Enter</kbd> run in a new tab</span>' +
      '<button class="folder" title="' + esc(folder) + '">Open my tools folder</button></div></div>';
    const input = $overlay.querySelector('.search');
    const list = $overlay.querySelector('.list');
    let items = [];
    let sel = 0;

    const mark = () => {
      const rows = list.querySelectorAll('.item');
      rows.forEach((el, i) => el.classList.toggle('sel', i === sel));
      if (rows[sel]) rows[sel].scrollIntoView({ block: 'nearest' });
    };
    const edit = dir => {
      closeDialog();
      openTab(init.claudeFound ? 'claude' : 'shell', dir);
    };
    const choose = async it => {
      if (it.create) {
        const res = await api.createTool(it.create);
        if (dialog !== own) return;
        if (res.error) it.row.querySelector('.path').textContent = res.error;
        else edit(res.dir);
      } else if (!it.error) {
        closeDialog();
        askTool(it, null, values => runTool(it, values));
      }
    };
    const build = () => {
      const name = input.value.trim();
      const q = name.toLowerCase();
      const match = t => !q || fuzzy(q, t.name.toLowerCase()) || t.description.toLowerCase().includes(q);
      const groups = [
        ['My tools', tools.filter(t => t.source === 'mine' && match(t))],
        ['Shared tools', tools.filter(t => t.source === 'shared' && match(t))],
        ['New', name ? [{ create: name, name: 'Create “' + name + '”', description: 'Adds it to my tools and opens ' + (init.claudeFound ? 'Claude' : 'a shell') + ' there to write it' }] : []],
      ];
      items = [];
      list.textContent = '';
      for (const [label, group] of groups) {
        if (group.length) list.insertAdjacentHTML('beforeend', '<div class="section">' + label + '</div>');
        for (const it of group) {
          const i = items.push(it) - 1;
          it.row = document.createElement('div');
          it.row.className = 'item';
          it.row.title = it.dir || '';
          it.row.innerHTML = '<span class="name">' + esc(it.name) + '</span>' +
            '<span class="path' + (it.error ? ' error' : '') + '">' + esc(it.error || it.description) + '</span>' +
            '<span class="actions">' + (it.create || it.error ? '' : '<button class="primary">Run</button>') +
            (it.editable ? '<button data-a="edit">Edit</button>' : '') + '</span>';
          it.row.addEventListener('mousemove', () => { if (sel !== i) { sel = i; mark(); } });
          it.row.addEventListener('click', e => { if (e.target.dataset.a === 'edit') edit(it.dir); else choose(it); });
          list.appendChild(it.row);
        }
      }
      if (!items.length) list.innerHTML = '<div class="empty-list">No tools yet. Type a name to create one.</div>';
      mark();
    };
    input.addEventListener('input', () => { sel = 0; build(); });
    input.addEventListener('keydown', e => {
      const step = LIST_STEPS[e.key];
      if (step) { e.preventDefault(); sel = Math.max(0, Math.min(items.length - 1, sel + step)); mark(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (items[sel]) choose(items[sel]); }
    });
    $overlay.querySelector('.folder').addEventListener('click', () => api.openFile({ path: folder }));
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
      ['Ctrl+Shift+P', 'Run or create a tool'],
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
    else if (ctrl && shift && !alt && e.code === 'KeyP') showTools();
    else if (ctrl && shift && !alt && e.code === 'KeyW') { if (pane) closePane(pane); }
    else if (ctrl && shift && !alt && e.code === 'KeyD') splitPane('shell');
    else if (ctrl && shift && !alt && e.code === 'KeyE') splitPane('claude');
    else if (ctrl && shift && !alt && e.code === 'KeyF') { if (pane) pane.view.openSearch(); }
    else if (ctrl && shift && !alt && e.code === 'KeyL') { if (pane) repaint(pane); }
    else if (ctrl && shift && !alt && e.code === 'KeyR') { if (pane) restartPane(pane); }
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
    const changes = info.count === 1 ? '1 new change' : info.count + ' new changes';
    const list = info.count ? ' with ' + changes + ':\n' + info.subjects.map(s => '• ' + s).join('\n') +
      (info.count > info.subjects.length ? '\n…' : '') : '.';
    $update.title = 'Klådan ' + info.version + ' is released' + list + '\n\nRestart to apply. Tabs and Claude conversations come back.';
    $update.hidden = false;
  }
  $update.addEventListener('click', () => api.restartForUpdate());
  showUpdate(init.update);
  api.on('update', showUpdate);

  // ---------------------------------------------------------------- plan usage

  const $usage = document.getElementById('usage');
  const $usageTip = document.getElementById('usage-tip');
  const USAGE_HIGH = 80;
  let usage = init.usage;

  function duration(ms) {
    const min = Math.max(1, Math.ceil(ms / 60000));
    const d = Math.floor(min / 1440), h = Math.floor(min / 60) % 24, m = min % 60;
    return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + m + 'm' : m + 'm';
  }

  function clock(time) {
    const at = new Date(time);
    const hour = at.toLocaleTimeString(init.locale || [], { hour: 'numeric', minute: '2-digit' });
    return at.toDateString() === new Date().toDateString() ? hour : at.toLocaleDateString('en', { weekday: 'short' }) + ' ' + hour;
  }

  // Between two checks the reset time is enough to know that a limit is empty again.
  function currentLimits() {
    const now = Date.now();
    return usage.limits.map(l => {
      const left = l.resetsAt ? l.resetsAt - now : null;
      const reset = left !== null && left <= 0;
      const elapsed = l.windowMs && left > 0 && left <= l.windowMs ? 100 - left / l.windowMs * 100 : null;
      const label = l.name.replace(/^Current /, '').replace(' (all models)', '').replace(/^./, c => c.toUpperCase());
      return { name: l.name, label, percent: reset ? 0 : l.percent, resetsAt: l.resetsAt, left, reset, elapsed };
    });
  }

  function meter(limit, withElapsed) {
    const level = limit.percent >= 95 ? ' full' : limit.percent >= USAGE_HIGH ? ' high' : '';
    return '<span class="meter' + level + '"><span class="fill" style="width:' + limit.percent + '%"></span>' +
      (withElapsed && limit.elapsed !== null ? '<span class="elapsed" style="left:' + limit.elapsed + '%"></span>' : '') + '</span>';
  }

  function renderUsage() {
    $usage.hidden = !usage;
    if (!usage) return;
    const limits = currentLimits();
    const shown = limits.filter((l, i) => i === 0 || l.percent >= USAGE_HIGH);
    $usage.innerHTML = shown.map(l => '<span class="limit">' + (shown.length > 1 ? '<span>' + esc(l.label) + '</span>' : '') + meter(l) +
      '<span class="percent">' + Math.round(l.percent) + '%</span>' + (l.left > 0 ? '<span class="left">' + duration(l.left) + '</span>' : '') + '</span>').join('');
    $usage.setAttribute('aria-label', 'Claude usage: ' + limits.map(l => l.label + ' ' + Math.round(l.percent) + '%' + (l.left > 0 ? ', resets in ' + duration(l.left) : '')).join('; '));
    if (!$usageTip.hidden) renderUsageTip(limits);
  }

  function renderUsageTip(limits) {
    const when = l => l.left === null ? '' : l.reset ? 'Reset at ' + clock(l.resetsAt) : 'Resets ' + clock(l.resetsAt) + ' · in ' + duration(l.left);
    const recent = usage.recent && usage.recent.rows.length ? usage.recent : null;
    const age = Date.now() - usage.at;
    $usageTip.innerHTML = limits.map(l => '<div class="limit"><div class="line"><span class="name">' + esc(l.name) + '</span><span>' + Math.round(l.percent) + '% used</span></div>' +
      meter(l, true) + '<div class="line muted"><span>' + esc(when(l)) + '</span>' +
      (l.elapsed !== null ? '<span class="passed">' + Math.round(l.elapsed) + '% of time passed</span>' : '') + '</div></div>').join('') +
      (recent ? '<div class="recent"><div class="line"><span class="name">' + esc(recent.title) + '</span><span class="muted">' + esc(recent.summary) + '</span></div>' +
        recent.rows.map(r => '<div class="share"><span>' + r.percent + '%</span><span class="muted">' + esc(r.text) + '</span></div>').join('') + '</div>' : '') +
      '<div class="foot">Updated ' + (age < 60000 ? 'just now' : duration(age - 59999) + ' ago') + ' · click to refresh</div>';
  }

  function showUsageTip(on) {
    $usageTip.hidden = !on;
    if (on) { renderUsage(); api.refreshUsage(); }
  }

  $usage.addEventListener('mouseenter', () => showUsageTip(true));
  $usage.addEventListener('mouseleave', () => showUsageTip(false));
  $usage.addEventListener('focus', () => showUsageTip(true));
  $usage.addEventListener('blur', () => showUsageTip(false));
  $usage.addEventListener('mousedown', e => e.preventDefault());
  $usage.addEventListener('click', () => api.refreshUsage(true));
  api.on('usage', next => { usage = next; renderUsage(); });
  setInterval(renderUsage, 20000);
  renderUsage();

  document.getElementById('add-tab').addEventListener('click', showNewTab);
  document.getElementById('tools-btn').addEventListener('click', showTools);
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
    const hints = [pane.kind === 'tool' ? 'R: run again' : 'Enter: start again'];
    if (pane.kind === 'claude' && pane.sessionId && pane.resumable) hints.push('R: resume the conversation');
    hints.push('Esc: close pane');
    const why = err || '[Process exited with code ' + code + ']';
    pane.view.notice(why + '\n' + hints.join(' · '));
    pane.view.setDead(true);
    setStatus(pane, 'exited');
    if (pane.kind === 'tool' && !isSeen(pane)) {
      toast(pane, pane.tool.name + (code === 0 ? ' finished' : ' failed'), code === 0 ? '' : err || 'Exit code ' + code);
      api.attention(true);
    }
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
      if (p.kind !== 'tool' && p.alive && p.status === 'working' && now - p.lastOutput > 30000) setStatus(p, 'idle');
    }
  }, 5000);

  // ---------------------------------------------------------------- startup

  window.__ct = { tabs, get activeTab() { return activeTab; }, openTab, splitPane, closePane, showNewTab, showTools, runTool, setStatus, handleHook };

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
