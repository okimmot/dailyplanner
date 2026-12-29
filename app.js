(() => {
  'use strict';

  const STORE_KEY = 'day-planner:v1';
  const SETTINGS_KEY = 'day-planner:settings';
  const TODO_KEY = 'day-planner:todos';
  const HOUR_H = 56;            // px per hour
  let PPM = HOUR_H / 60;        // px per minute (rescaled to fit the window on wide screens)
  const SNAP = 15;              // grid for clicking a new task onto the schedule (minutes)
  const FREE_STEP = 5;          // grid for dragging and resizing when nothing is close enough to stick to
  const STICK_PX = 7;           // how close (on screen) an edge has to be to stick
  const DAY = 27 * 60;          // the timeline can run until 03:00 the next day
  const CHECK_SVG = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.5l2.5 2.5 4.5-5.5"/></svg>';

  // ---------- helpers ----------

  const $ = (sel) => document.querySelector(sel);
  const pad = (n) => String(n).padStart(2, '0');
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const hhmm = (m) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
  const timeRange = (start, dur) => `${hhmm(start)} – ${hhmm(start + dur)}`;
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  function fmtDur(m) {
    m = Math.round(m);
    const h = Math.floor(m / 60), r = m % 60;
    if (h && r) return `${h}h ${r}m`;
    return h ? `${h}h` : `${r}m`;
  }

  // A clock time like 01:30 typed into a start field means "after midnight" when the
  // day is set to run past 24:00 and that time falls before the day's start.
  function parseTime(s) {
    const m = /^(\d{1,2}):(\d{2})/.exec(s || '');
    if (!m) return null;
    let t = +m[1] * 60 + +m[2];
    if (t < settings.dayStart * 60 && t + 1440 <= settings.dayEnd * 60) t += 1440;
    return clamp(t, 0, DAY - 5);
  }

  function dateKey(d = new Date()) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // "Now" on the planner's own clock. If the day runs past midnight (e.g. to 03:00),
  // the hours after midnight still belong to the day that started before them.
  function logicalNow() {
    const d = new Date();
    let m = d.getHours() * 60 + d.getMinutes();
    let date = d;
    if (m < Math.max(0, settings.dayEnd - 24) * 60) {
      m += 1440;
      date = new Date(d.getTime() - 86400000);
    }
    return { m, date };
  }

  const nowMin = () => logicalNow().m;
  const todayKey = () => dateKey(logicalNow().date);

  function el(tag, attrs = {}, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else node.setAttribute(k, v === true ? '' : v);
    }
    node.append(...kids.filter(Boolean));
    return node;
  }

  // ---------- state ----------

  function readJSON(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  }

  function loadSettings() {
    const s = readJSON(SETTINGS_KEY) || {};
    const dayStart = Number.isInteger(s.dayStart) ? clamp(s.dayStart, 0, 23) : 6;
    const dayEnd = Number.isInteger(s.dayEnd) ? clamp(s.dayEnd, dayStart + 1, 27) : 24;
    return { dayStart, dayEnd, theme: s.theme === 'dark' ? 'dark' : 'light' };
  }

  function cleanTasks(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((t) => t && typeof t.title === 'string')
      .map((t) => ({
        id: String(t.id || uid()),
        title: t.title,
        start: Number.isFinite(t.start) ? clamp(Math.round(t.start), 0, DAY - 5) : null,
        dur: Number.isFinite(t.dur) ? clamp(Math.round(t.dur), 1, DAY) : 30,
        done: !!t.done,
      }));
  }

  // Today's plan only. When the date changes, yesterday's unfinished tasks are
  // parked in `carry` until the user brings them over or dismisses them.
  function loadState() {
    const saved = readJSON(STORE_KEY);
    const today = todayKey();
    // A saved date that is ahead of the logical date (setting changed after midnight) is kept as is.
    if (saved && saved.date >= today) {
      return { date: saved.date, tasks: cleanTasks(saved.tasks), carry: cleanTasks(saved.carry), carryFrom: saved.carryFrom || null };
    }
    let carry = [], carryFrom = null;
    if (saved) {
      const unfinished = cleanTasks(saved.tasks).filter((t) => !t.done);
      if (unfinished.length) { carry = unfinished; carryFrom = saved.date; }
      else { carry = cleanTasks(saved.carry); carryFrom = saved.carryFrom || null; }
    }
    return { date: today, tasks: [], carry, carryFrom };
  }

  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* storage unavailable */ }
  }

  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* storage unavailable */ }
  }

  let settings = loadSettings();
  let state = loadState();
  let view = [settings.dayStart * 60, settings.dayEnd * 60];
  let drag = null;
  let draft = null;
  let editingId = null;
  let suppressClick = false;
  let lastMinute = -1;

  const findTask = (id) => state.tasks.find((t) => t.id === id);
  const scheduled = () => state.tasks.filter((t) => t.start != null);
  const selectedDur = () => +$('#newDur').value || 30;

  // ---------- elements ----------

  const grid = $('#grid'), hoursEl = $('#hours'), lane = $('#lane');
  const listEl = $('#unscheduled');
  const editor = $('#editor'), editForm = $('#editForm');
  const editTitle = $('#editTitle'), editStart = $('#editStart'), editDur = $('#editDur'), editDone = $('#editDone');
  const newTitle = $('#newTitle'), newStart = $('#newStart');
  const dayStartSel = $('#dayStart'), dayEndSel = $('#dayEnd');
  let nowLine = null, pastEl = null, slotEl = null;

  // ---------- header + stats ----------

  function renderHeader() {
    const d = logicalNow().date;
    $('#dayName').textContent = d.toLocaleDateString('en-GB', { weekday: 'long' });
    $('#dateStr').textContent = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
    $('#clock').textContent = hhmm(nowMin());

    const total = state.tasks.length;
    const planned = state.tasks.reduce((s, t) => s + t.dur, 0);
    const done = state.tasks.reduce((s, t) => s + (t.done ? t.dur : 0), 0);
    const todo = planned - done;
    const remaining = Math.max(0, settings.dayEnd * 60 - Math.max(nowMin(), settings.dayStart * 60));
    const free = remaining - todo;

    const summary = $('#summary');
    summary.className = 'summary';
    if (!total) {
      summary.textContent = 'Nothing planned yet';
    } else if (!todo) {
      summary.textContent = `▲ All ${total} done`;
      summary.classList.add('good');
    } else if (free >= 0) {
      summary.textContent = `▲ ${fmtDur(todo)} to do · ${fmtDur(free)} to spare`;
      summary.classList.add('good');
    } else {
      summary.textContent = `▼ ${fmtDur(todo)} to do · ${fmtDur(-free)} more than the day has left`;
      summary.classList.add('bad');
    }

    $('#statPlanned').textContent = fmtDur(planned);
    $('#statDone').textContent = fmtDur(done);
    $('#statTodo').textContent = fmtDur(todo);
    const freeEl = $('#statFree');
    freeEl.textContent = free < 0 ? `−${fmtDur(-free)}` : fmtDur(free);
    freeEl.classList.toggle('bad', free < 0);
    $('#progressFill').style.width = planned ? `${(done / planned) * 100}%` : '0';
  }

  function renderCarry() {
    const box = $('#carry');
    box.hidden = !state.carry.length;
    if (!state.carry.length) return;
    let from = 'an earlier day';
    if (state.carryFrom) {
      const then = new Date(state.carryFrom + 'T00:00');
      const days = Math.round((new Date(state.date + 'T00:00') - then) / 86400000);
      from = days === 1 ? 'yesterday' : then.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    }
    const n = state.carry.length;
    $('#carryText').textContent = `${n} unfinished ${n === 1 ? 'task' : 'tasks'} from ${from}`;
  }

  // ---------- timeline ----------

  function viewRange() {
    let s = settings.dayStart * 60, e = settings.dayEnd * 60;
    for (const t of scheduled()) {
      s = Math.min(s, Math.floor(t.start / 60) * 60);
      e = Math.max(e, Math.ceil((t.start + t.dur) / 60) * 60);
    }
    return [s, Math.min(e, DAY)];
  }

  // Side-by-side columns for tasks that overlap in time.
  function layout(items) {
    const out = new Map();
    let cluster = [], cols = [], clusterEnd = -1;
    const flush = () => {
      for (const t of cluster) out.get(t.id).n = cols.length;
      cluster = []; cols = []; clusterEnd = -1;
    };
    for (const t of items) {
      const end = t.start + t.dur;   // tasks that only touch stay in one column
      if (cluster.length && t.start >= clusterEnd) flush();
      let c = cols.findIndex((colEnd) => colEnd <= t.start);
      if (c === -1) { c = cols.length; cols.push(end); } else cols[c] = end;
      out.set(t.id, { col: c, n: 1 });
      cluster.push(t);
      clusterEnd = Math.max(clusterEnd, end);
    }
    flush();
    return out;
  }

  // Block style by its height in pixels, since the scale changes to fit the screen.
  function sizeClass(dur) {
    const h = dur * PPM;
    if (h < 24) return ' row tiny';
    if (h < 50) return ' row';
    return h >= 70 ? ' tall' : '';
  }

  // On wide screens the whole day is squeezed to fit the window height (no scrolling).
  // On phones it keeps a fixed, readable hour height instead.
  const FIT = matchMedia('(min-width: 901px)');
  const MIN_PPM = 26 / 60, MAX_PPM = 72 / 60;

  function fitScale() {
    if (!FIT.matches) { PPM = HOUR_H / 60; return; }
    const top = grid.getBoundingClientRect().top + scrollY;
    const avail = innerHeight - top - 34;
    PPM = clamp(avail / (view[1] - view[0]), MIN_PPM, MAX_PPM);
  }

  function checkButton(t) {
    return el('button', {
      class: 'check', type: 'button', role: 'checkbox',
      'aria-checked': String(t.done), 'aria-label': 'Done', html: CHECK_SVG,
    });
  }

  // `room` is the time until the following task, so short blocks never cover it.
  function blockEl(t, pos, vs, now, room) {
    const overdue = !t.done && t.start + t.dur <= now;
    const node = el('div', {
      class: 'block' + sizeClass(t.dur) + (t.done ? ' done' : '') + (overdue ? ' overdue' : ''),
      'data-id': t.id, tabindex: '0', role: 'button',
      'aria-label': `${t.title}, ${timeRange(t.start, t.dur)}`,
    },
      checkButton(t),
      el('div', { class: 'b-text' },
        el('span', { class: 'b-title', text: t.title }),
        el('span', { class: 'b-time', text: timeRange(t.start, t.dur) })));
    const height = Math.max(t.dur * PPM - 2, Math.min(14, room * PPM - 1));
    if (height >= 14) node.append(el('div', { class: 'grip' }));
    node.style.top = `${(t.start - vs) * PPM}px`;
    node.style.height = `${height}px`;
    node.style.left = `${(pos.col / pos.n) * 100}%`;
    node.style.width = `calc(${100 / pos.n}% - ${pos.n > 1 ? 3 : 0}px)`;
    return node;
  }

  function renderTimeline() {
    view = viewRange();
    fitScale();
    const [vs, ve] = view;
    const now = nowMin();
    grid.style.height = `${(ve - vs) * PPM}px`;

    hoursEl.replaceChildren();
    for (let m = vs; m <= ve; m += 60) {
      const line = el('div', { class: 'hour' }, el('span', { text: hhmm(m) }));
      line.style.top = `${(m - vs) * PPM}px`;
      hoursEl.append(line);
    }

    const items = scheduled().sort((a, b) => a.start - b.start || b.dur - a.dur);
    const pos = layout(items);
    pastEl = el('div', { class: 'past' });
    slotEl = el('div', { class: 'slot' });
    nowLine = el('div', { class: 'now' });
    const blocks = items.map((t, i) => {
      const next = items.slice(i + 1).find((o) => o.start >= t.start + t.dur);
      return blockEl(t, pos.get(t.id), vs, now, next ? next.start - t.start : Infinity);
    });
    lane.replaceChildren(pastEl, slotEl, ...blocks, nowLine);
    positionNow();
  }

  function positionNow() {
    if (!nowLine) return;
    const [vs, ve] = view;
    const now = nowMin();
    const inView = now >= vs && now <= ve;
    nowLine.hidden = !inView;
    nowLine.style.top = `${(now - vs) * PPM}px`;
    pastEl.style.height = `${(clamp(now, vs, ve) - vs) * PPM}px`;
  }

  // ---------- unscheduled list ----------

  function renderUnscheduled() {
    const items = state.tasks.filter((t) => t.start == null);
    listEl.replaceChildren(...items.map((t) =>
      el('li', { class: 'u-item' + (t.done ? ' done' : ''), 'data-id': t.id },
        checkButton(t),
        el('span', { class: 'u-title', text: t.title }),
        el('span', { class: 'u-dur', text: fmtDur(t.dur) }),
        !t.done && el('button', { class: 'chip place', type: 'button', title: 'Put in the next free slot', text: 'Place' }))));
    $('#placeAll').hidden = items.filter((t) => !t.done).length < 2;
  }

  function render() {
    renderHeader();
    renderCarry();
    renderTimeline();
    renderUnscheduled();
  }

  function commit() {
    save();
    render();
  }

  // ---------- scheduling ----------

  // First gap that fits, starting exactly now or exactly where the task in the way ends.
  function nextFree(dur) {
    const from = Math.max(nowMin(), settings.dayStart * 60);
    const busy = scheduled();
    let s = from, hit;
    while ((hit = busy.find((b) => s < b.start + b.dur && b.start < s + dur))) s = hit.start + hit.dur;
    return s + dur <= settings.dayEnd * 60 ? s : clamp(from, 0, Math.max(0, DAY - dur));
  }

  function place(t) {
    t.start = nextFree(t.dur);
    t.dur = Math.min(t.dur, DAY - t.start);
  }

  function revealBlock(id) {
    const node = lane.querySelector(`.block[data-id="${CSS.escape(id)}"]`);
    if (node) node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  // ---------- sticking ----------
  // Tasks "click" onto the edges of other tasks and onto the current time.

  const stickRange = () => clamp(Math.round(STICK_PX / PPM), 5, 10);   // minutes

  // The closest point within reach of `value`, if any.
  function nearest(points, value) {
    let best = null;
    for (const p of points) {
      const off = Math.abs(p.at - value);
      if (off <= stickRange() && (!best || off < Math.abs(best.at - value))) best = p;
    }
    return best;
  }

  // Start of a dragged task: right after a task or "now", or ending right where one of them
  // is. `line` is the time the two meet (null when it is not stuck to anything).
  function stickStart(raw, dur, id, free) {
    const [vs, ve] = view;
    const points = [];
    if (!free) {
      const now = nowMin();
      for (const o of scheduled()) {
        if (o.id === id) continue;
        points.push({ at: o.start + o.dur, line: o.start + o.dur }, { at: o.start - dur, line: o.start });
      }
      points.push({ at: now, line: now }, { at: now - dur, line: now });
    }
    const hit = nearest(points.filter((p) => p.at >= vs && p.at <= ve - dur), raw);
    const at = hit ? hit.at : Math.round(raw / FREE_STEP) * FREE_STEP;
    return { start: Math.max(vs, Math.min(at, ve - dur)), line: hit ? hit.line : null };
  }

  // End of a task being resized: the next task's start, or "now".
  function stickEnd(raw, start, id, free) {
    const times = free ? [] : [nowMin(), ...scheduled().filter((o) => o.id !== id).map((o) => o.start)];
    const points = times.filter((t) => t >= start + 5 && t <= view[1]).map((t) => ({ at: t, line: t }));
    const hit = nearest(points, raw);
    return { end: hit ? hit.at : Math.round(raw / FREE_STEP) * FREE_STEP, line: hit ? hit.line : null };
  }

  // Start for a task clicked onto empty space: the quarter hour, unless a task (or "now")
  // ends around there, or the next task begins so soon that it should end flush with it.
  function createStart(y, dur) {
    const at = view[0] + y / PPM;
    const reach = stickRange();
    const tasks = scheduled();
    let start = Math.floor(at / SNAP) * SNAP;
    const ends = [nowMin(), ...tasks.map((t) => t.start + t.dur)];
    const before = ends.filter((e) => e >= Math.min(start, at - reach) && e <= at + reach);
    if (before.length) {
      start = Math.max(...before);
    } else {
      const next = Math.min(...tasks.map((t) => t.start).filter((s) => s > at && s <= start + dur + reach));
      if (Number.isFinite(next)) {
        start = Math.max(next - dur, ...ends.filter((e) => e <= at));
      }
    }
    return clamp(Math.round(start), view[0], DAY - SNAP);
  }

  function showGuide(line) {
    const guide = drag.guide;
    guide.hidden = line == null;
    if (line == null) return;
    guide.style.top = `${(line - view[0]) * PPM}px`;
    guide.firstChild.textContent = line === nowMin() ? 'now' : hhmm(line);
  }

  // ---------- inline create ----------

  function startDraft(start) {
    const dur = Math.min(selectedDur(), DAY - start);
    const input = el('input', { type: 'text', placeholder: `New task at ${hhmm(start)}`, maxlength: '120', enterkeyhint: 'done' });
    const node = el('div', { class: 'block draft' }, input);
    node.style.top = `${(start - view[0]) * PPM}px`;
    node.style.height = `${Math.max(dur * PPM - 2, 34)}px`;
    node.style.left = '0';
    node.style.width = '100%';
    slotEl.style.display = 'none';
    lane.append(node);

    let finished = false;
    const finish = (keep) => {
      if (finished) return;
      finished = true;
      draft = null;
      const title = input.value.trim();
      if (keep && title) state.tasks.push({ id: uid(), title, start, dur, done: false });
      commit();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    draft = node;
    input.focus();
  }

  // ---------- drag: move, resize, place ----------

  function beginDrag(e, kind, task, node) {
    drag = {
      kind, task, node,
      x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY,
      grab: e.clientY - node.getBoundingClientRect().top,
      start: task.start, dur: task.dur,
      active: false, over: false, free: false, ghost: null, preview: null, guide: null,
    };
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragEnd);
    window.addEventListener('pointercancel', cancelDrag);
  }

  function activateDrag() {
    drag.active = true;
    document.body.classList.add(drag.kind === 'resize' ? 'resizing' : 'dragging');
    drag.node.classList.add('dragging');
    if (slotEl) slotEl.style.display = 'none';
    drag.guide = el('div', { class: 'guide', hidden: true }, el('span'));
    lane.append(drag.guide);
    if (drag.kind === 'place') {
      drag.ghost = el('div', { class: 'ghost', text: drag.task.title });
      document.body.append(drag.ghost);
      drag.preview = el('div', { class: 'block preview' + sizeClass(drag.dur) },
        el('div', { class: 'b-text' },
          el('span', { class: 'b-title', text: drag.task.title }),
          el('span', { class: 'b-time' })));
      drag.preview.style.left = '0';
      drag.preview.style.width = '100%';
      drag.preview.style.height = `${Math.max(drag.dur * PPM - 2, 14)}px`;
      drag.preview.hidden = true;
      lane.append(drag.preview);
    }
    requestAnimationFrame(autoScroll);
  }

  function updateDrag() {
    const rect = lane.getBoundingClientRect();
    const [vs, ve] = view;
    const d = drag;
    if (d.kind === 'move') {
      const stuck = stickStart(vs + (d.y - rect.top - d.grab) / PPM, d.dur, d.task.id, d.free);
      d.start = stuck.start;
      showGuide(stuck.line);
      d.node.style.top = `${(d.start - vs) * PPM}px`;
      d.node.querySelector('.b-time').textContent = timeRange(d.start, d.dur);
    } else if (d.kind === 'resize') {
      const stuck = stickEnd(vs + (d.y - rect.top) / PPM, d.start, d.task.id, d.free);
      d.dur = clamp(stuck.end - d.start, 5, ve - d.start);
      showGuide(stuck.line);
      d.node.style.height = `${Math.max(d.dur * PPM - 2, 14)}px`;
      d.node.querySelector('.b-time').textContent = timeRange(d.start, d.dur);
    } else {
      d.over = d.x >= rect.left && d.x <= rect.right && d.y >= rect.top && d.y <= rect.bottom;
      d.ghost.style.transform = `translate(${d.x + 12}px, ${d.y + 12}px)`;
      d.ghost.hidden = d.over;
      d.preview.hidden = !d.over;
      if (!d.over) showGuide(null);
      if (d.over) {
        const stuck = stickStart(vs + (d.y - rect.top - 12) / PPM, d.dur, d.task.id, d.free);
        d.start = stuck.start;
        showGuide(stuck.line);
        d.preview.style.top = `${(d.start - vs) * PPM}px`;
        d.preview.querySelector('.b-time').textContent = timeRange(d.start, Math.min(d.dur, DAY - d.start));
      }
    }
  }

  function autoScroll() {
    if (!drag || !drag.active) return;
    const edge = 70;
    let dy = 0;
    if (drag.y < edge) dy = -Math.min(18, (edge - drag.y) / 4);
    else if (drag.y > innerHeight - edge) dy = Math.min(18, (drag.y - (innerHeight - edge)) / 4);
    if (dy) { scrollBy(0, dy); updateDrag(); }
    requestAnimationFrame(autoScroll);
  }

  function onDragMove(e) {
    drag.x = e.clientX;
    drag.y = e.clientY;
    drag.free = e.shiftKey;   // hold Shift to move without sticking
    if (!drag.active) {
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 4) return;
      activateDrag();
    }
    updateDrag();
  }

  function endDrag() {
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragEnd);
    window.removeEventListener('pointercancel', cancelDrag);
    document.body.classList.remove('dragging', 'resizing');
    drag.ghost?.remove();
    const finished = drag;
    drag = null;
    return finished;
  }

  function onDragEnd() {
    const d = endDrag();
    if (!d.active) return;            // a plain click; the click handler takes it
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    if (d.kind === 'place') {
      if (d.over) {
        d.task.start = d.start;
        d.task.dur = Math.min(d.dur, DAY - d.start);
      }
    } else {
      d.task.start = d.start;
      d.task.dur = d.dur;
    }
    commit();
  }

  function cancelDrag() {
    if (!drag) return;
    endDrag();
    render();
  }

  // ---------- timeline events ----------

  lane.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || e.button !== 0 || drag) return;
    const node = e.target.closest('.block');
    if (!node || !node.dataset.id || e.target.closest('.check')) return;
    const task = findTask(node.dataset.id);
    if (task) beginDrag(e, e.target.closest('.grip') ? 'resize' : 'move', task, node);
  });

  lane.addEventListener('click', (e) => {
    if (suppressClick) return;
    const node = e.target.closest('.block');
    if (node && node.dataset.id) {
      const task = findTask(node.dataset.id);
      if (!task) return;
      if (e.target.closest('.check')) { task.done = !task.done; commit(); }
      else openEditor(task.id);
      return;
    }
    if (e.target !== lane || draft) return;
    const y = e.clientY - lane.getBoundingClientRect().top;
    startDraft(createStart(y, selectedDur()));
  });

  lane.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('block') && e.target.dataset.id) {
      e.preventDefault();
      openEditor(e.target.dataset.id);
    }
  });

  lane.addEventListener('pointermove', (e) => {
    if (!slotEl || e.pointerType !== 'mouse') return;
    if (e.target !== lane || drag || draft) { slotEl.style.display = 'none'; return; }
    const y = e.clientY - lane.getBoundingClientRect().top;
    const start = createStart(y, selectedDur());
    const dur = Math.min(selectedDur(), DAY - start);
    slotEl.style.display = 'flex';
    slotEl.style.top = `${(start - view[0]) * PPM}px`;
    slotEl.style.height = `${Math.max(dur * PPM - 2, 14)}px`;
    slotEl.textContent = `+ ${hhmm(start)}`;
  });

  lane.addEventListener('pointerleave', () => { if (slotEl) slotEl.style.display = 'none'; });

  // ---------- unscheduled events ----------

  listEl.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || e.button !== 0 || drag) return;
    const node = e.target.closest('.u-item');
    if (!node || e.target.closest('button')) return;
    const task = findTask(node.dataset.id);
    if (task) beginDrag(e, 'place', task, node);
  });

  listEl.addEventListener('click', (e) => {
    if (suppressClick) return;
    const node = e.target.closest('.u-item');
    const task = node && findTask(node.dataset.id);
    if (!task) return;
    if (e.target.closest('.check')) { task.done = !task.done; commit(); }
    else if (e.target.closest('.place')) { place(task); commit(); revealBlock(task.id); }
    else openEditor(task.id);
  });

  $('#placeAll').addEventListener('click', () => {
    for (const t of state.tasks) if (t.start == null && !t.done) place(t);
    commit();
  });

  // ---------- add form ----------

  // Length sliders: 1–300 min in one-minute steps (the editor's can stretch for longer tasks).
  // Each slider is paired with a number box ("23") and an "1h 30m" hint that stay in sync.
  const newField = { num: $('#newDurNum'), hint: $('#newDurHint') };
  const editField = { num: $('#editDurNum'), hint: $('#editDurHint') };

  function showHint(input, f) {
    const m = +input.value;
    f.hint.textContent = m >= 60 ? fmtDur(m) : '';
  }

  function showLen(input, f) {
    f.num.value = input.value;
    showHint(input, f);
  }

  // Tick marks every 15 min; the labelled ones are buttons that jump straight to that length.
  const LABELLED = [30, 60, 120, 180, 240, 300];
  const SNAP_RADIUS = 3;   // minutes a dragged thumb is pulled toward a 15-minute mark

  function buildTicks(box, input) {
    const min = +input.min, max = +input.max;
    const at = (v) => `${(v - min) / (max - min)}`;
    box.replaceChildren();
    for (let v = 15; v <= max; v += 15) {
      const major = LABELLED.includes(v);
      const tick = el('span', { class: 'tick' + (major ? ' major' : '') });
      tick.style.setProperty('--p', at(v));
      box.append(tick);
      if (!major) continue;
      const label = el('button', { class: 'tick-label', type: 'button', text: v < 60 ? `${v}m` : `${v / 60}h`, 'aria-label': `${fmtDur(v)}` });
      label.style.setProperty('--p', at(v));
      label.addEventListener('click', () => {
        input.value = String(v);
        input.dispatchEvent(new Event('input'));
      });
      box.append(label);
    }
  }

  function setupSlider(input, f, ticks) {
    // Typing a number moves the slider; it is clamped to the slider's range when you leave the box.
    f.num.addEventListener('input', () => {
      const v = parseInt(f.num.value, 10);
      if (!Number.isFinite(v) || v < 1) return;
      input.value = String(Math.min(v, +input.max));
      showHint(input, f);
    });
    f.num.addEventListener('change', () => showLen(input, f));
    f.num.addEventListener('focus', () => f.num.select());

    let pointerDown = false;
    input.addEventListener('pointerdown', () => { pointerDown = true; });
    window.addEventListener('pointerup', () => { pointerDown = false; });
    window.addEventListener('pointercancel', () => { pointerDown = false; });
    input.addEventListener('input', () => {
      // Only dragging snaps; arrow keys still move one minute at a time for exact values.
      if (pointerDown) {
        const near = Math.round(+input.value / 15) * 15;
        if (near >= +input.min && near <= +input.max && Math.abs(near - +input.value) <= SNAP_RADIUS) {
          input.value = String(near);
        }
      }
      showLen(input, f);
    });
    showLen(input, f);
    buildTicks(ticks, input);
  }

  const newDur = $('#newDur');
  setupSlider(newDur, newField, $('#newDurTicks'));
  setupSlider(editDur, editField, $('#editDurTicks'));

  $('#addForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const title = newTitle.value.trim();
    if (!title) { newTitle.focus(); return; }
    const start = parseTime(newStart.value);
    const dur = start == null ? selectedDur() : Math.min(selectedDur(), DAY - start);
    const task = { id: uid(), title, start, dur, done: false };
    state.tasks.push(task);
    newTitle.value = '';
    newStart.value = '';
    commit();
    newTitle.focus();
    if (start != null) revealBlock(task.id);
  });

  // ---------- editor ----------

  function openEditor(id) {
    const t = findTask(id);
    if (!t) return;
    editingId = id;
    editTitle.value = t.title;
    editStart.value = t.start == null ? '' : hhmm(t.start);
    editDur.max = String(Math.max(300, t.dur));   // keep tasks resized past 300 editable
    editDur.value = String(t.dur);
    editDur.dispatchEvent(new Event('input'));   // refresh the number box and hint
    buildTicks($('#editDurTicks'), editDur);
    editDone.checked = t.done;
    $('#editUnschedule').hidden = t.start == null;
    editor.showModal();
  }

  editForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const t = findTask(editingId);
    if (t) {
      t.title = editTitle.value.trim() || t.title;
      t.start = parseTime(editStart.value);
      t.dur = +editDur.value || t.dur;
      if (t.start != null) t.dur = Math.min(t.dur, DAY - t.start);
      t.done = editDone.checked;
    }
    editor.close();
    commit();
  });

  $('#editUnschedule').addEventListener('click', () => {
    editStart.value = '';
    $('#editUnschedule').hidden = true;
  });

  $('#editDelete').addEventListener('click', () => {
    state.tasks = state.tasks.filter((t) => t.id !== editingId);
    editor.close();
    commit();
  });

  $('#editCancel').addEventListener('click', () => editor.close());
  editor.addEventListener('click', (e) => { if (e.target === editor) editor.close(); });

  // ---------- to-do list ----------
  // Separate from the day's plan: to-dos persist across days until removed.

  function loadTodos() {
    const list = readJSON(TODO_KEY);
    if (!Array.isArray(list)) return [];
    return list
      .filter((t) => t && typeof t.text === 'string')
      .map((t) => ({ id: String(t.id || uid()), text: t.text, done: !!t.done }));
  }

  let todos = loadTodos();
  const todoList = $('#todoList'), todoInput = $('#todoInput');

  function saveTodos() {
    try { localStorage.setItem(TODO_KEY, JSON.stringify(todos)); } catch { /* storage unavailable */ }
  }

  function renderTodos() {
    const ordered = [...todos.filter((t) => !t.done), ...todos.filter((t) => t.done)];
    todoList.replaceChildren(...ordered.map((t) =>
      el('li', { class: 't-item' + (t.done ? ' done' : ''), 'data-id': t.id },
        checkButton(t),
        el('span', { class: 't-text', text: t.text }),
        el('button', { class: 't-del', type: 'button', 'aria-label': `Delete ${t.text}`, text: '×' }))));
    $('#clearTodos').hidden = !todos.some((t) => t.done);
  }

  function commitTodos() {
    saveTodos();
    renderTodos();
  }

  $('#todoForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = todoInput.value.trim();
    if (!text) { todoInput.focus(); return; }
    todos.push({ id: uid(), text, done: false });
    todoInput.value = '';
    commitTodos();
    todoInput.focus();
  });

  todoList.addEventListener('click', (e) => {
    const item = e.target.closest('.t-item');
    const todo = item && todos.find((t) => t.id === item.dataset.id);
    if (!todo) return;
    if (e.target.closest('.t-del')) todos = todos.filter((t) => t !== todo);
    else if (e.target.closest('.check, .t-text')) todo.done = !todo.done;
    else return;
    commitTodos();
  });

  $('#clearTodos').addEventListener('click', () => {
    todos = todos.filter((t) => !t.done);
    commitTodos();
  });

  // ---------- theme ----------

  const themeToggle = $('#themeToggle');

  function applyTheme() {
    const dark = settings.theme === 'dark';
    if (dark) document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    themeToggle.textContent = dark ? 'Light' : 'Dark';
    themeToggle.setAttribute('aria-label', `Switch to ${dark ? 'light' : 'dark'} mode`);
  }

  themeToggle.addEventListener('click', () => {
    settings.theme = settings.theme === 'dark' ? 'light' : 'dark';
    saveSettings();
    applyTheme();
  });

  // ---------- day range, clear, carry-over ----------

  function fillRange() {
    dayStartSel.replaceChildren(...Array.from({ length: 24 }, (_, h) => el('option', { value: String(h), text: hhmm(h * 60) })));
    dayEndSel.replaceChildren(...Array.from({ length: 27 }, (_, i) => {
      const h = i + 1;
      // 24:00 is the default end; later options run into the next morning.
      return el('option', { value: String(h), text: h === 24 ? '24:00' : h > 24 ? `${hhmm(h * 60)} +1` : hhmm(h * 60) });
    }));
    dayStartSel.value = String(settings.dayStart);
    dayEndSel.value = String(settings.dayEnd);
  }

  dayStartSel.addEventListener('change', () => {
    settings.dayStart = +dayStartSel.value;
    if (settings.dayEnd <= settings.dayStart) settings.dayEnd = settings.dayStart + 1;
    saveSettings(); fillRange(); render();
  });

  dayEndSel.addEventListener('change', () => {
    settings.dayEnd = +dayEndSel.value;
    if (settings.dayStart >= settings.dayEnd) settings.dayStart = settings.dayEnd - 1;
    saveSettings(); fillRange(); render();
  });

  $('#clearDay').addEventListener('click', () => {
    if (!state.tasks.length) return;
    if (!confirm('Remove all of today’s tasks?')) return;
    state.tasks = [];
    commit();
  });

  $('#carryBring').addEventListener('click', () => {
    state.tasks.push(...state.carry.map((t) => ({ ...t, id: uid(), start: null, done: false })));
    state.carry = [];
    state.carryFrom = null;
    commit();
  });

  $('#carryDismiss').addEventListener('click', () => {
    state.carry = [];
    state.carryFrom = null;
    commit();
  });

  // ---------- keyboard ----------

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drag) { cancelDrag(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || editor.open) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if (!typing && (e.key === '/' || e.key === 'n')) {
      e.preventDefault();
      newTitle.focus();
    }
  });

  // ---------- clock, day rollover, other tabs ----------

  function tick() {
    if (todayKey() > state.date) {
      if (drag) cancelDrag();
      if (editor.open) editor.close();
      state = loadState();
      commit();
      return;
    }
    const m = nowMin();
    if (m === lastMinute) return;
    lastMinute = m;
    renderHeader();
    if (!drag && !draft) renderTimeline();
    else positionNow();
  }

  let resizeFrame = 0;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => { if (!drag && !draft) renderTimeline(); });
  });

  setInterval(tick, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });

  window.addEventListener('storage', (e) => {
    if (e.key === STORE_KEY && !drag && !draft && !editor.open) { state = loadState(); render(); }
    if (e.key === TODO_KEY) { todos = loadTodos(); renderTodos(); }
    if (e.key === SETTINGS_KEY) { settings = loadSettings(); applyTheme(); fillRange(); render(); }
  });

  // ---------- start ----------

  applyTheme();
  fillRange();
  renderTodos();
  lastMinute = nowMin();
  commit();

  // Side-by-side layout only: if the current time is below the fold, open with it in view.
  if (nowLine && !nowLine.hidden && matchMedia('(min-width: 901px)').matches) {
    const y = nowLine.getBoundingClientRect().top;
    if (y > innerHeight - 100) scrollTo(0, scrollY + y - innerHeight * 0.35);
  }
})();
