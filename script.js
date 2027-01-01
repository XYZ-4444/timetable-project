(() => {
  'use strict';

  /* ========== CONSTANTS & CONFIG ========== */
  const STORAGE_KEYS = {
    USERS: 'sv_users',
    CURRENT_USER: 'sv_cur',
    DATA_PREFIX: 'sv_data_',
  };

  const DEFAULT_ACCENT_COLOR = '#EAC54F';

  const POMODORO = {
    FOCUS_SECONDS: 25 * 60,
    BREAK_SECONDS: 5 * 60,
    RING_RADIUS: 110,
  };

  const DAYS_SHORT = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

  const QUOTES = [
    'Discipline beats motivation.',
    'Small steps every day.',
    'Future you is watching.',
    'Consistency > intensity.',
    'You are your only competitor.',
    'One pomodoro at a time.',
  ];

  const ATTENDANCE_THRESHOLDS = {
    GOOD: 75,
    WARN: 60,
  };

  const createDefaultDB = () => ({
    subjects: [],
    schedule: {},
    attendance: {},
    notes: [],
    goals: [],
    exams: [],
    streak: { count: 0, last: null },
    xp: 0,
    pomToday: { date: null, count: 0 },
  });

  /* ========== STATE ========== */
  let currentUser = null;
  let DB = createDefaultDB();
  let calendarDate = new Date();
  calendarDate.setDate(1);

  let editingSlotId = null;
  let editingSubjId = null;
  let editingNoteId = null;
  let chartRefs = {};
  let clockInterval = null;
  let alarmInterval = null;
  let alarmedKeys = new Set();

  const pomState = {
    remaining: POMODORO.FOCUS_SECONDS,
    total: POMODORO.FOCUS_SECONDS,
    mode: 'focus',
    running: false,
    interval: null,
  };

  /* ========== DOM & GENERAL UTILITIES ========== */
  const $ = (id) => document.getElementById(id);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function formatDateKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseLocalDate(dateKey) {
    const [y, m, d] = dateKey.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  async function hashText(text) {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  }

  function beep() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = 800;
      gain.gain.setValueAtTime(0.3, ctx.currentTime);
      osc.start();
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 1);
      osc.stop(ctx.currentTime + 1);
    } catch {
      // Ignore audio errors when autoplay is blocked.
    }
  }

  let toastTimer = null;
  function toast(message) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function notify(title, body) {
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body });
    }
    toast(`${title} - ${body}`);
  }

  function openModal(id) {
    $(id).classList.add('open');
  }

  function closeModal(id) {
    $(id).classList.remove('open');
  }

  function closeAllModals() {
    $$('.modal.open').forEach((modal) => modal.classList.remove('open'));
  }

  /* ========== STORAGE ========== */
  const dataKey = () => `${STORAGE_KEYS.DATA_PREFIX}${currentUser}`;

  function getUsers() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEYS.USERS)) || {};
    } catch {
      return {};
    }
  }

  function saveUsers(users) {
    localStorage.setItem(STORAGE_KEYS.USERS, JSON.stringify(users));
  }

  function loadDB() {
    DB = createDefaultDB();
    try {
      const saved = JSON.parse(localStorage.getItem(dataKey()));
      if (saved && typeof saved === 'object') {
        const { theme: _ignoredTheme, ...rest } = saved;
        DB = { ...createDefaultDB(), ...rest };
      }
    } catch {
      // Keep default state if stored JSON is corrupted.
    }
  }

  function saveDB() {
    localStorage.setItem(dataKey(), JSON.stringify(DB));
  }

  /* ========== DOMAIN HELPERS ========== */
  const getSubjectById = (id) => DB.subjects.find((s) => s.id === id);

  function buildSlotSubjectMap() {
    const map = {};
    Object.values(DB.schedule).forEach((slots) => {
      (slots || []).forEach((slot) => {
        map[slot.id] = slot.subjectId;
      });
    });
    return map;
  }

  function getSubjectStats() {
    const out = {};
    DB.subjects.forEach((s) => {
      out[s.id] = { name: s.name, color: s.color, p: 0, a: 0 };
    });

    const slotToSubject = buildSlotSubjectMap();
    Object.values(DB.attendance).forEach((dayRecord) => {
      Object.entries(dayRecord).forEach(([slotId, status]) => {
        const subjectId = slotToSubject[slotId];
        if (!subjectId || !out[subjectId]) return;
        if (status === 'p') out[subjectId].p++;
        else if (status === 'a') out[subjectId].a++;
      });
    });

    return out;
  }

  function getOverallAttendance() {
    let present = 0;
    let total = 0;
    Object.values(getSubjectStats()).forEach((s) => {
      present += s.p;
      total += s.p + s.a;
    });
    return {
      present,
      total,
      pct: total ? Math.round((present / total) * 100) : 0,
    };
  }

  function bumpStreak() {
    const today = new Date().toDateString();
    if (DB.streak.last === today) return;

    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);

    DB.streak.count = DB.streak.last === yesterday.toDateString()
      ? DB.streak.count + 1
      : 1;
    DB.streak.last = today;
    DB.xp += 5;
    saveDB();
  }

  /* ========== AUTH ========== */
  function toggleAuth() {
    const loginForm = $('loginForm');
    const signupForm = $('signupForm');
    const showingLogin = !loginForm.classList.contains('hidden');
    loginForm.classList.toggle('hidden', showingLogin);
    signupForm.classList.toggle('hidden', !showingLogin);
  }

  async function handleSignup(event) {
    event.preventDefault();
    const name = $('sName').value.trim();
    const email = $('sEmail').value.trim().toLowerCase();
    const pass = $('sPass').value;

    if (!name || !email || pass.length < 4) {
      toast('Fill all fields (password must be at least 4 characters)');
      return;
    }

    const users = getUsers();
    if (users[email]) {
      toast('User already exists');
      return;
    }

    users[email] = { name, pass: await hashText(pass), created: Date.now() };
    saveUsers(users);
    currentUser = email;
    sessionStorage.setItem(STORAGE_KEYS.CURRENT_USER, email);
    toast('Account created. Logging in...');
    initApp();
  }

  async function handleLogin(event) {
    event.preventDefault();
    const email = $('lEmail').value.trim().toLowerCase();
    const pass = $('lPass').value;
    const users = getUsers();

    if (!users[email]) {
      toast('User not found');
      return;
    }
    if (users[email].pass !== await hashText(pass)) {
      toast('Wrong password');
      return;
    }

    currentUser = email;
    sessionStorage.setItem(STORAGE_KEYS.CURRENT_USER, email);
    initApp();
  }

  function logout() {
    sessionStorage.removeItem(STORAGE_KEYS.CURRENT_USER);
    location.reload();
  }

  function eraseUser() {
    if (!confirm('Erase ALL data for this user?')) return;
    localStorage.removeItem(dataKey());
    location.reload();
  }

  /* ========== RENDER ORCHESTRATION ========== */
  function fillSelects() {
    const options = DB.subjects
      .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`)
      .join('');

    ['slotSubj', 'predSubj', 'noteSubj'].forEach((id) => {
      const el = $(id);
      if (el) el.innerHTML = `<option value="">Select subject</option>${options}`;
    });
  }

  function renderAll() {
    fillSelects();
    renderCalendar();
    renderSchedule();
    renderSubjects();
    renderNotes();
    renderGoals();
    renderExams();
    renderDashboard();
    renderAttendance();
    renderCharts();
  }

  /* ========== DASHBOARD ========== */
  function renderDashboard() {
    const att = getOverallAttendance();
    $('wAtt').textContent = `${att.pct}%`;
    $('wAttSub').textContent = `${att.present} / ${att.total} classes`;
    $('wStreak').textContent = DB.streak.count;

    const todaySlots = (DB.schedule[new Date().getDay()] || []).slice()
      .sort((a, b) => a.start.localeCompare(b.start));
    $('wToday').textContent = todaySlots.length;
    $('wTodaySub').textContent = todaySlots.length ? 'Open Timetable to view' : 'Free day';
    $('wXp').textContent = DB.xp;
    $('wLvl').textContent = `Level ${Math.floor(DB.xp / 100) + 1}`;

    const todayEl = $('todaySched');
    if (!todaySlots.length) {
      todayEl.innerHTML = '<p class="empty-msg">No classes scheduled today.</p>';
    } else {
      todayEl.innerHTML = todaySlots.map((slot) => {
        const sub = getSubjectById(slot.subjectId);
        if (!sub) return '';
        const roomPill = slot.room
          ? `<span class="pill"><span class="color-dot pill-dot" style="background:${escapeHtml(sub.color)}"></span>${escapeHtml(slot.room)}</span>`
          : '';
        return `
          <div class="slot">
            <div class="time">${escapeHtml(slot.start)}</div>
            <div class="name">${escapeHtml(sub.name)}</div>
            ${roomPill}
          </div>`;
      }).join('');
    }

    const done = DB.goals.filter((g) => g.done).length;
    const total = DB.goals.length;
    $('goalBar').style.width = `${total ? (done / total) * 100 : 0}%`;
    $('goalLbl').textContent = `${done} / ${total} tasks`;

    const quote = QUOTES[new Date().getDate() % QUOTES.length];
    $('quote').textContent = `"${quote}"`;
  }

  function startClock() {
    const clockEl = $('clock');
    const tick = () => {
      const now = new Date();
      const dateText = now.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
      const timeText = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      clockEl.textContent = `${dateText} • ${timeText}`;
    };
    tick();
    clearInterval(clockInterval);
    clockInterval = setInterval(tick, 1000);
  }

  /* ========== CALENDAR & ATTENDANCE MODAL ========== */
  function changeMonth(delta) {
    calendarDate.setMonth(calendarDate.getMonth() + delta);
    renderCalendar();
  }

  function renderCalendar() {
    $('calDays').innerHTML = DAYS_SHORT.map((d) => `<div class="dn">${d}</div>`).join('');

    const year = calendarDate.getFullYear();
    const month = calendarDate.getMonth();
    $('calTitle').textContent = calendarDate.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const todayKey = formatDateKey(new Date());

    const cells = [];
    for (let i = 0; i < firstDay; i++) {
      cells.push('<div class="cal-cell muted"></div>');
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dateKey = formatDateKey(new Date(year, month, day));
      const att = DB.attendance[dateKey];
      const classes = ['cal-cell'];

      if (dateKey === todayKey) classes.push('today');
      if (att) {
        const vals = Object.values(att);
        if (vals.length && vals.every((v) => v === 'p')) classes.push('present');
        else if (vals.length && vals.every((v) => v === 'a')) classes.push('absent');
      }

      cells.push(
        `<div class="${classes.join(' ')}" data-date="${dateKey}">${day}${att ? '<div class="dot"></div>' : ''}</div>`
      );
    }

    $('calGrid').innerHTML = cells.join('');
  }

  function openAttModal(dateKey) {
    const date = parseLocalDate(dateKey);
    const slots = DB.schedule[date.getDay()] || [];
    if (!slots.length) {
      toast('No classes scheduled this day');
      return;
    }

    $('attModalTitle').textContent = `Attendance - ${date.toDateString()}`;
    const current = DB.attendance[dateKey] || {};

    $('attModalBody').innerHTML = slots.map((slot) => {
      const sub = getSubjectById(slot.subjectId);
      if (!sub) return '';
      const status = current[slot.id] || '';
      return `
        <div class="slot">
          <div class="time">${escapeHtml(slot.start)}</div>
          <div class="name">
            <span class="color-dot" style="background:${escapeHtml(sub.color)}"></span>${escapeHtml(sub.name)}
          </div>
          <div class="slot-actions">
            <button type="button" class="btn sm ${status === 'p' ? '' : 'ghost'}" data-action="mark-att" data-date="${dateKey}" data-slot="${escapeHtml(slot.id)}" data-val="p">P</button>
            <button type="button" class="btn sm ${status === 'a' ? 'danger' : 'danger-ghost'}" data-action="mark-att" data-date="${dateKey}" data-slot="${escapeHtml(slot.id)}" data-val="a">A</button>
            <button type="button" class="btn sm ghost" data-action="mark-att" data-date="${dateKey}" data-slot="${escapeHtml(slot.id)}" data-val="" aria-label="Clear attendance"><i class="fa-solid fa-minus"></i></button>
          </div>
        </div>`;
    }).join('');

    openModal('attModal');
  }

  function markAtt(dateKey, slotId, value) {
    const dayRecord = DB.attendance[dateKey] || {};
    const prev = dayRecord[slotId];

    if (!value) delete dayRecord[slotId];
    else dayRecord[slotId] = value;

    if (Object.keys(dayRecord).length) DB.attendance[dateKey] = dayRecord;
    else delete DB.attendance[dateKey];

    if (value === 'p' && prev !== 'p') DB.xp += 5;

    saveDB();
    openAttModal(dateKey);
    renderCalendar();
    renderDashboard();
    renderAttendance();
    renderCharts();
  }

  /* ========== TIMETABLE / SCHEDULE ========== */
  function openSlotModal(slotId = null) {
    const day = Number($('dayPick').value);
    const slot = slotId ? (DB.schedule[day] || []).find((s) => s.id === slotId) : null;
    editingSlotId = slot ? slot.id : null;

    $('slotModalTitle').textContent = slot ? 'Edit Class' : 'Add Class';
    $('slotSubj').value = slot ? slot.subjectId : '';
    $('slotStart').value = slot ? slot.start : '09:00';
    $('slotEnd').value = slot ? slot.end : '10:00';
    $('slotRoom').value = slot ? slot.room || '' : '';
    $('slotAlarm').checked = slot ? Boolean(slot.alarm) : false;
    openModal('slotModal');
  }

  function saveSlot() {
    const day = Number($('dayPick').value);
    const subjectId = $('slotSubj').value;
    if (!subjectId) {
      toast('Select a subject');
      return;
    }

    const slot = {
      id: editingSlotId || String(Date.now()),
      subjectId,
      start: $('slotStart').value,
      end: $('slotEnd').value,
      room: $('slotRoom').value.trim(),
      alarm: $('slotAlarm').checked,
    };

    DB.schedule[day] = DB.schedule[day] || [];
    if (editingSlotId) {
      const idx = DB.schedule[day].findIndex((s) => s.id === editingSlotId);
      if (idx >= 0) DB.schedule[day][idx] = slot;
    } else {
      DB.schedule[day].push(slot);
    }

    saveDB();
    closeModal('slotModal');
    renderSchedule();
    renderDashboard();
    renderCalendar();
  }

  function deleteSlot(slotId) {
    if (!confirm('Delete this class?')) return;
    const day = Number($('dayPick').value);
    DB.schedule[day] = (DB.schedule[day] || []).filter((s) => s.id !== slotId);
    saveDB();
    renderSchedule();
    renderDashboard();
    renderCalendar();
  }

  function renderSchedule() {
    const day = Number($('dayPick').value);
    const list = DB.schedule[day] || [];
    const el = $('schedList');

    if (!list.length) {
      el.innerHTML = '<p class="empty-msg">No classes for this day.</p>';
      return;
    }

    el.innerHTML = list.map((slot) => {
      const sub = getSubjectById(slot.subjectId) || { name: '?', color: '#71717A' };
      const roomHtml = slot.room ? `<span class="slot-room"> • ${escapeHtml(slot.room)}</span>` : '';
      const alarmHtml = slot.alarm
        ? '<i class="fa-solid fa-bell alarm-icon" title="Alarm enabled" aria-label="Alarm enabled"></i>'
        : '';
      return `
        <div class="slot" draggable="true" data-id="${escapeHtml(slot.id)}">
          <div class="time">${escapeHtml(slot.start)}-${escapeHtml(slot.end)}</div>
          <div class="name">
            <span class="color-dot" style="background:${escapeHtml(sub.color)}"></span>${escapeHtml(sub.name)}${roomHtml}${alarmHtml}
          </div>
          <div class="slot-actions">
            <button type="button" class="btn sm ghost" data-action="edit-slot" data-id="${escapeHtml(slot.id)}" aria-label="Edit class"><i class="fa-solid fa-pen"></i></button>
            <button type="button" class="btn sm danger-ghost" data-action="delete-slot" data-id="${escapeHtml(slot.id)}" aria-label="Delete class"><i class="fa-solid fa-xmark"></i></button>
          </div>
        </div>`;
    }).join('');

    bindScheduleDragDrop(el, day);
  }

  function bindScheduleDragDrop(container, day) {
    let draggedId = null;

    $$('.slot', container).forEach((row) => {
      row.addEventListener('dragstart', () => {
        draggedId = row.dataset.id;
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => row.classList.remove('dragging'));
      row.addEventListener('dragover', (e) => e.preventDefault());
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        const arr = DB.schedule[day] || [];
        const fromIdx = arr.findIndex((x) => x.id === draggedId);
        const toIdx = arr.findIndex((x) => x.id === row.dataset.id);
        if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;

        const [moved] = arr.splice(fromIdx, 1);
        arr.splice(toIdx, 0, moved);
        saveDB();
        renderSchedule();
      });
    });
  }

  /* ========== SUBJECTS ========== */
  function openSubjModal(subjectId = null) {
    const subj = subjectId ? getSubjectById(subjectId) : null;
    editingSubjId = subj ? subj.id : null;

    $('subjModalTitle').textContent = subj ? 'Edit Subject' : 'Add Subject';
    $('subjName').value = subj ? subj.name : '';
    $('subjColor').value = subj ? subj.color : DEFAULT_ACCENT_COLOR;
    openModal('subjModal');
  }

  function saveSubj() {
    const name = $('subjName').value.trim();
    if (!name) {
      toast('Enter name');
      return;
    }

    const color = $('subjColor').value;
    if (editingSubjId) {
      const subj = getSubjectById(editingSubjId);
      if (subj) {
        subj.name = name;
        subj.color = color;
      }
    } else {
      DB.subjects.push({ id: String(Date.now()), name, color });
    }

    saveDB();
    closeModal('subjModal');
    renderSubjects();
    fillSelects();
    renderSchedule();
    renderAttendance();
    renderCharts();
  }

  function deleteSubj(subjectId) {
    if (!confirm('Delete subject? Schedule entries using it will become invalid.')) return;
    DB.subjects = DB.subjects.filter((s) => s.id !== subjectId);
    saveDB();
    renderSubjects();
    fillSelects();
    renderSchedule();
    renderAttendance();
    renderCharts();
  }

  function renderSubjects() {
    const el = $('subjList');
    if (!DB.subjects.length) {
      el.innerHTML = '<p class="empty-msg">No subjects yet. Add one to get started.</p>';
      return;
    }

    el.innerHTML = DB.subjects.map((sub) => `
      <div class="subj-row">
        <div><span class="color-dot" style="background:${escapeHtml(sub.color)}"></span><b>${escapeHtml(sub.name)}</b></div>
        <div class="slot-actions">
          <button type="button" class="btn sm ghost" data-action="edit-subj" data-id="${escapeHtml(sub.id)}">Edit</button>
          <button type="button" class="btn sm danger-ghost" data-action="delete-subj" data-id="${escapeHtml(sub.id)}">Delete</button>
        </div>
      </div>`).join('');
  }

  /* ========== ATTENDANCE SUMMARY & PREDICTOR ========== */
  function renderAttendance() {
    const stats = Object.values(getSubjectStats());
    const el = $('attSummary');

    if (!stats.length) {
      el.innerHTML = '<p class="empty-msg">Add subjects first.</p>';
      return;
    }

    el.innerHTML = stats.map((s) => {
      const total = s.p + s.a;
      const pct = total ? Math.round((s.p / total) * 100) : 0;
      const colorVar = pct >= ATTENDANCE_THRESHOLDS.GOOD
        ? 'var(--good)'
        : pct >= ATTENDANCE_THRESHOLDS.WARN
          ? 'var(--warn)'
          : 'var(--bad)';

      return `
        <div class="att-item">
          <div class="att-item__header">
            <span><span class="color-dot" style="background:${escapeHtml(s.color)}"></span>${escapeHtml(s.name)}</span>
            <b style="color:${colorVar}">${pct}% (${s.p}/${total})</b>
          </div>
          <div class="bar"><div style="width:${pct}%;background:${colorVar}"></div></div>
        </div>`;
    }).join('');
  }

  function calculatePrediction() {
    const subjectId = $('predSubj').value;
    const target = Number($('predTarget').value) || ATTENDANCE_THRESHOLDS.GOOD;
    if (!subjectId) {
      toast('Select subject');
      return;
    }

    const s = getSubjectStats()[subjectId];
    const total = s.p + s.a;
    const pct = total ? (s.p / total) * 100 : 0;
    let html = `<b>${escapeHtml(s.name)}</b><br>Current: ${pct.toFixed(1)}% (${s.p}/${total})<br><br>`;

    if (pct >= target) {
      let canSkip = 0;
      while ((s.p / (total + canSkip + 1)) * 100 >= target) canSkip++;
      html += `<i class="fa-solid fa-circle-check status-good" aria-hidden="true"></i>You can skip <b>${canSkip}</b> upcoming class${canSkip !== 1 ? 'es' : ''} and still maintain ${target}%.`;
    } else {
      let need = 0;
      while (((s.p + need) / (total + need)) * 100 < target) need++;
      html += `<i class="fa-solid fa-triangle-exclamation status-warn" aria-hidden="true"></i>You need to attend <b>${need}</b> consecutive class${need !== 1 ? 'es' : ''} to reach ${target}%.`;
    }

    $('predOut').innerHTML = html;
  }

  /* ========== CHARTS ========== */
  function destroyChart(key) {
    if (chartRefs[key]) {
      chartRefs[key].destroy();
      delete chartRefs[key];
    }
  }

  function renderCharts() {
    if (typeof Chart === 'undefined') return;

    const styles = getComputedStyle(document.documentElement);
    const textColor = styles.getPropertyValue('--text').trim() || '#F5F5F5';
    const mutedColor = styles.getPropertyValue('--muted').trim() || '#A1A1AA';
    const primaryColor = styles.getPropertyValue('--primary').trim() || DEFAULT_ACCENT_COLOR;
    const gridColor = styles.getPropertyValue('--grid-line').trim() || 'rgba(255, 255, 255, 0.07)';
    const chartFill = 'rgba(234, 197, 79, 0.1)';

    const labels = [];
    const trendData = [];
    const today = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      labels.push(d.toLocaleDateString(undefined, { weekday: 'short' }));

      const vals = Object.values(DB.attendance[formatDateKey(d)] || {});
      const present = vals.filter((v) => v === 'p').length;
      trendData.push(vals.length ? Math.round((present / vals.length) * 100) : 0);
    }

    ['weekChart', 'weekChart2'].forEach((id) => {
      const ctx = $(id);
      if (!ctx) return;
      destroyChart(id);
      chartRefs[id] = new Chart(ctx, {
        type: 'line',
        data: {
          labels,
          datasets: [{
            label: 'Attendance %',
            data: trendData,
            borderColor: primaryColor,
            backgroundColor: chartFill,
            borderWidth: 2,
            tension: 0.35,
            fill: true,
            pointBackgroundColor: primaryColor,
            pointBorderColor: '#080808',
            pointBorderWidth: 2,
            pointRadius: 4,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { labels: { color: textColor } } },
          scales: {
            x: { ticks: { color: mutedColor }, grid: { color: gridColor } },
            y: { min: 0, max: 100, ticks: { color: mutedColor }, grid: { color: gridColor } },
          },
        },
      });
    });

    const stats = Object.values(getSubjectStats()).filter((s) => s.p + s.a > 0);
    const pieCtx = $('pieChart');
    if (pieCtx) {
      destroyChart('pie');
      chartRefs.pie = new Chart(pieCtx, {
        type: 'doughnut',
        data: {
          labels: stats.map((s) => s.name),
          datasets: [{
            data: stats.map((s) => s.p + s.a),
            backgroundColor: stats.map((s) => s.color),
            borderColor: '#111111',
            borderWidth: 2,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { labels: { color: textColor } } },
        },
      });
    }

    const barCtx = $('barChart');
    if (barCtx) {
      destroyChart('bar');
      chartRefs.bar = new Chart(barCtx, {
        type: 'bar',
        data: {
          labels: stats.map((s) => s.name),
          datasets: [{
            label: '% Attendance',
            data: stats.map((s) => Math.round((s.p / (s.p + s.a)) * 100)),
            backgroundColor: stats.map((s) => s.color),
            borderRadius: 6,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { labels: { color: textColor } } },
          scales: {
            x: { ticks: { color: mutedColor }, grid: { color: gridColor } },
            y: { min: 0, max: 100, ticks: { color: mutedColor }, grid: { color: gridColor } },
          },
        },
      });
    }
  }

  /* ========== POMODORO ========== */
  function pomInit() {
    const today = new Date().toDateString();
    if (DB.pomToday.date !== today) {
      DB.pomToday = { date: today, count: 0 };
      saveDB();
    }
    $('pomCount').textContent = DB.pomToday.count;
    pomDraw();
  }

  function pomDraw() {
    const mins = Math.floor(pomState.remaining / 60);
    const secs = pomState.remaining % 60;
    $('pomTime').textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    $('pomLbl').textContent = pomState.running
      ? (pomState.mode === 'focus' ? 'Focusing' : 'Break')
      : 'Ready';
    $('pomMode').textContent = pomState.mode === 'focus' ? 'Focus Time' : 'Break Time';
    $('pomTimerRing').classList.toggle('is-running', pomState.running);

    const circumference = 2 * Math.PI * POMODORO.RING_RADIUS;
    $('pomRing').style.strokeDashoffset = circumference * (1 - pomState.remaining / pomState.total);
  }

  function pomStart() {
    if (pomState.running) return;
    pomState.running = true;
    pomDraw();
    pomState.interval = setInterval(() => {
      pomState.remaining--;
      if (pomState.remaining <= 0) pomDone();
      else pomDraw();
    }, 1000);
  }

  function pomPause() {
    pomState.running = false;
    clearInterval(pomState.interval);
    pomDraw();
  }

  function pomReset() {
    pomPause();
    pomState.remaining = pomState.mode === 'focus'
      ? POMODORO.FOCUS_SECONDS
      : POMODORO.BREAK_SECONDS;
    pomState.total = pomState.remaining;
    pomDraw();
  }

  function pomDone() {
    pomPause();
    beep();
    if (pomState.mode === 'focus') {
      DB.pomToday.count++;
      DB.xp += 20;
      saveDB();
      notify('Focus complete', 'Take a 5 minute break.');
      pomState.mode = 'break';
      pomState.remaining = POMODORO.BREAK_SECONDS;
    } else {
      notify('Break over', 'Back to focus.');
      pomState.mode = 'focus';
      pomState.remaining = POMODORO.FOCUS_SECONDS;
    }
    pomState.total = pomState.remaining;
    $('pomCount').textContent = DB.pomToday.count;
    pomDraw();
    renderDashboard();
  }

  /* ========== NOTES ========== */
  function openNoteModal(noteId = null) {
    const note = noteId ? DB.notes.find((n) => n.id === noteId) : null;
    editingNoteId = note ? note.id : null;

    $('noteModalTitle').textContent = note ? 'Edit Note' : 'New Note';
    $('noteTitle').value = note ? note.title : '';
    $('noteSubj').value = note ? note.subjectId || '' : '';
    $('noteTags').value = note ? (note.tags || []).join(', ') : '';
    $('noteBody').value = note ? note.body : '';
    $('noteColor').value = note ? note.color : DEFAULT_ACCENT_COLOR;
    openModal('noteModal');
  }

  function saveNote() {
    const title = $('noteTitle').value.trim();
    if (!title) {
      toast('Enter title');
      return;
    }

    const note = {
      id: editingNoteId || String(Date.now()),
      title,
      subjectId: $('noteSubj').value,
      tags: $('noteTags').value.split(',').map((t) => t.trim()).filter(Boolean),
      body: $('noteBody').value,
      color: $('noteColor').value,
      updated: Date.now(),
    };

    if (editingNoteId) {
      const idx = DB.notes.findIndex((n) => n.id === editingNoteId);
      if (idx >= 0) DB.notes[idx] = note;
    } else {
      DB.notes.unshift(note);
    }

    saveDB();
    closeModal('noteModal');
    renderNotes();
  }

  function deleteNote(noteId) {
    if (!confirm('Delete note?')) return;
    DB.notes = DB.notes.filter((n) => n.id !== noteId);
    saveDB();
    renderNotes();
  }

  function renderNotes() {
    const query = ($('noteSearch').value || '').toLowerCase();
    const list = DB.notes.filter((n) =>
      !query
      || n.title.toLowerCase().includes(query)
      || n.body.toLowerCase().includes(query)
      || (n.tags || []).some((t) => t.toLowerCase().includes(query))
    );

    const el = $('notesList');
    if (!list.length) {
      el.innerHTML = '<p class="empty-msg">No notes yet.</p>';
      return;
    }

    el.innerHTML = list.map((note) => {
      const sub = getSubjectById(note.subjectId);
      const subHtml = sub
        ? `<span class="color-dot" style="background:${escapeHtml(sub.color)}"></span>${escapeHtml(sub.name)} `
        : '';
      const tagsHtml = (note.tags || [])
        .map((t) => `<span class="tag">#${escapeHtml(t)}</span>`)
        .join('');
      const accentColor = escapeHtml(note.color || DEFAULT_ACCENT_COLOR);

      return `
        <div class="note" style="border-left-color:${accentColor}">
          <div class="meta">
            <span>${subHtml}${new Date(note.updated).toLocaleDateString()}</span>
            <span class="note-actions">
              <button type="button" class="btn sm ghost" data-action="edit-note" data-id="${escapeHtml(note.id)}" aria-label="Edit note"><i class="fa-solid fa-pen"></i></button>
              <button type="button" class="btn sm danger-ghost" data-action="delete-note" data-id="${escapeHtml(note.id)}" aria-label="Delete note"><i class="fa-solid fa-xmark"></i></button>
            </span>
          </div>
          <span class="title">${escapeHtml(note.title)}</span>
          <div class="body">${escapeHtml(note.body)}</div>
          ${tagsHtml ? `<div class="note-tags">${tagsHtml}</div>` : ''}
        </div>`;
    }).join('');
  }

  /* ========== GOALS ========== */
  function addGoal() {
    const text = prompt('Goal text:');
    if (!text || !text.trim()) return;
    DB.goals.push({ id: String(Date.now()), text: text.trim(), done: false });
    saveDB();
    renderGoals();
    renderDashboard();
  }

  function toggleGoal(goalId) {
    const goal = DB.goals.find((g) => g.id === goalId);
    if (!goal) return;
    goal.done = !goal.done;
    if (goal.done) DB.xp += 10;
    saveDB();
    renderGoals();
    renderDashboard();
  }

  function deleteGoal(goalId) {
    DB.goals = DB.goals.filter((g) => g.id !== goalId);
    saveDB();
    renderGoals();
    renderDashboard();
  }

  function renderGoals() {
    const el = $('goalsList');
    if (!DB.goals.length) {
      el.innerHTML = '<p class="empty-msg">No goals yet.</p>';
      return;
    }

    el.innerHTML = DB.goals.map((goal) => `
      <div class="slot">
        <input class="goal-check" type="checkbox" ${goal.done ? 'checked' : ''} data-action="toggle-goal" data-id="${escapeHtml(goal.id)}">
        <div class="name ${goal.done ? 'goal-name--done' : ''}">${escapeHtml(goal.text)}</div>
        <button type="button" class="btn sm danger-ghost" data-action="delete-goal" data-id="${escapeHtml(goal.id)}" aria-label="Delete goal"><i class="fa-solid fa-xmark"></i></button>
      </div>`).join('');
  }

  /* ========== EXAMS ========== */
  function addExam() {
    const name = $('examName').value.trim();
    const date = $('examDate').value;
    if (!name || !date) {
      toast('Fill both fields');
      return;
    }

    DB.exams.push({ id: String(Date.now()), name, date });
    saveDB();
    $('examName').value = '';
    $('examDate').value = '';
    renderExams();
  }

  function deleteExam(examId) {
    DB.exams = DB.exams.filter((e) => e.id !== examId);
    saveDB();
    renderExams();
  }

  function renderExams() {
    const el = $('examList');
    if (!DB.exams.length) {
      el.innerHTML = '<p class="empty-msg">No exams added.</p>';
      return;
    }

    const now = new Date();
    now.setHours(0, 0, 0, 0);

    el.innerHTML = DB.exams.slice()
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((exam) => {
        const examDate = parseLocalDate(exam.date);
        const days = Math.ceil((examDate - now) / 86400000);
        const colorVar = days < 7 ? 'var(--bad)' : days < 30 ? 'var(--warn)' : 'var(--primary)';

        return `
          <div class="slot">
            <div class="name">
              <b>${escapeHtml(exam.name)}</b><br>
              <span class="exam-date">${examDate.toDateString()}</span>
            </div>
            <div class="exam-days" style="color:${colorVar}">${days >= 0 ? `${days}d` : 'past'}</div>
            <button type="button" class="btn sm danger-ghost" data-action="delete-exam" data-id="${escapeHtml(exam.id)}" aria-label="Delete exam"><i class="fa-solid fa-xmark"></i></button>
          </div>`;
      }).join('');
  }

  /* ========== ALARMS & NOTIFICATIONS ========== */
  function checkAlarms() {
    const now = new Date();
    const slots = DB.schedule[now.getDay()] || [];

    slots.forEach((slot) => {
      if (!slot.alarm) return;
      const [hour, minute] = slot.start.split(':').map(Number);
      const target = new Date();
      target.setHours(hour, minute - 10, 0, 0);

      const key = `${formatDateKey(now)}:${slot.id}`;
      if (now >= target && now < new Date(target.getTime() + 60000) && !alarmedKeys.has(key)) {
        alarmedKeys.add(key);
        const sub = getSubjectById(slot.subjectId);
        const roomNote = slot.room ? ` • ${slot.room}` : '';
        notify(`Upcoming: ${sub ? sub.name : 'Class'}`, `Starts at ${slot.start}${roomNote}`);
        beep();
      }
    });
  }

  function requestNotifications() {
    if (!('Notification' in window)) {
      toast('Notifications are not supported in this browser');
      return;
    }
    Notification.requestPermission().then((permission) => toast(`Notification permission: ${permission}`));
  }

  /* ========== EXPORT / IMPORT ========== */
  function exportData() {
    const blob = new Blob([JSON.stringify(DB, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `studyverse-${currentUser}-${Date.now()}.json`;
    link.click();
    URL.revokeObjectURL(url);
    toast('Data exported');
  }

  function importData(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        const { theme: _ignoredTheme, ...rest } = parsed && typeof parsed === 'object' ? parsed : {};
        DB = { ...createDefaultDB(), ...rest };
        saveDB();
        renderAll();
        pomInit();
        toast('Data imported');
      } catch {
        toast('Invalid JSON file');
      } finally {
        event.target.value = '';
      }
    };
    reader.readAsText(file);
  }

  /* ========== NAVIGATION & EVENT BINDING ========== */
  const ACTION_HANDLERS = {
    'toggle-auth': toggleAuth,
    'logout': logout,
    'toggle-sidebar': () => $('sidebar').classList.toggle('open'),
    'export-data': exportData,
    'trigger-import': () => $('importFile').click(),
    'prev-month': () => changeMonth(-1),
    'next-month': () => changeMonth(1),
    'open-slot-modal': () => openSlotModal(),
    'edit-slot': (el) => openSlotModal(el.dataset.id),
    'delete-slot': (el) => deleteSlot(el.dataset.id),
    'save-slot': saveSlot,
    'open-subj-modal': () => openSubjModal(),
    'edit-subj': (el) => openSubjModal(el.dataset.id),
    'delete-subj': (el) => deleteSubj(el.dataset.id),
    'save-subj': saveSubj,
    'predict': calculatePrediction,
    'pom-start': pomStart,
    'pom-pause': pomPause,
    'pom-reset': pomReset,
    'open-note-modal': () => openNoteModal(),
    'edit-note': (el) => openNoteModal(el.dataset.id),
    'delete-note': (el) => deleteNote(el.dataset.id),
    'save-note': saveNote,
    'add-goal': addGoal,
    'delete-goal': (el) => deleteGoal(el.dataset.id),
    'add-exam': addExam,
    'delete-exam': (el) => deleteExam(el.dataset.id),
    'ask-notif': requestNotifications,
    'erase-user': eraseUser,
    'mark-att': (el) => markAtt(el.dataset.date, el.dataset.slot, el.dataset.val),
  };

  function setupNav() {
    $$('.nav button').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('.nav button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');

        const tab = btn.dataset.tab;
        $$('.section').forEach((sec) => sec.classList.remove('active'));
        $(`tab-${tab}`).classList.add('active');
        $('pageTitle').textContent = btn.textContent.trim();
        $('sidebar').classList.remove('open');

        if (tab === 'stats') renderCharts();
      });
    });
  }

  function setupGlobalEvents() {
    $('loginForm').addEventListener('submit', handleLogin);
    $('signupForm').addEventListener('submit', handleSignup);
    $('dayPick').addEventListener('change', renderSchedule);
    $('noteSearch').addEventListener('input', renderNotes);
    $('importFile').addEventListener('change', importData);

    // Delegated click handler for actions, modal controls, and calendar days.
    document.addEventListener('click', (event) => {
      const closeBtn = event.target.closest('[data-close-modal]');
      if (closeBtn) {
        closeModal(closeBtn.dataset.closeModal);
        return;
      }

      if (event.target.classList.contains('modal')) {
        event.target.classList.remove('open');
        return;
      }

      const calCell = event.target.closest('.cal-cell[data-date]');
      if (calCell) {
        openAttModal(calCell.dataset.date);
        return;
      }

      const actionEl = event.target.closest('[data-action]');
      if (!actionEl) return;

      const handler = ACTION_HANDLERS[actionEl.dataset.action];
      if (handler && actionEl.type !== 'checkbox') {
        handler(actionEl);
      }
    });

    document.addEventListener('change', (event) => {
      if (event.target.matches('[data-action="toggle-goal"]')) {
        toggleGoal(event.target.dataset.id);
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeAllModals();
    });
  }

  /* ========== APP INIT & BOOT ========== */
  function initApp() {
    loadDB();
    $('authScreen').classList.add('hidden');
    $('app').classList.remove('hidden');
    $('userLbl').textContent = getUsers()[currentUser].name;
    $('dayPick').value = String(new Date().getDay());

    bumpStreak();
    pomInit();
    renderAll();
    startClock();

    clearInterval(alarmInterval);
    alarmInterval = setInterval(checkAlarms, 30000);
    checkAlarms();
  }

  function bindTiltTarget(el, maxDeg) {
    el.addEventListener('pointermove', (event) => {
      const rect = el.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      const rotateY = (x - 0.5) * (maxDeg * 2);
      const rotateX = (0.5 - y) * (maxDeg * 2);

      el.style.setProperty('--rx', `${rotateX.toFixed(2)}deg`);
      el.style.setProperty('--ry', `${rotateY.toFixed(2)}deg`);
      el.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`);
      el.style.setProperty('--my', `${(y * 100).toFixed(1)}%`);
    });

    el.addEventListener('pointerleave', () => {
      el.style.setProperty('--rx', '0deg');
      el.style.setProperty('--ry', '0deg');
    });
  }

  function setupCardTilt() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (!window.matchMedia('(pointer: fine)').matches) return;

    $$('.widget').forEach((el) => bindTiltTarget(el, 14));
    $$('.timer-ring').forEach((el) => bindTiltTarget(el, 12));
    $$('.auth-card').forEach((el) => bindTiltTarget(el, 8));
  }

  function boot() {
    document.documentElement.removeAttribute('data-theme');
    setupNav();
    setupGlobalEvents();
    setupCardTilt();

    const savedUser = sessionStorage.getItem(STORAGE_KEYS.CURRENT_USER);
    if (savedUser && getUsers()[savedUser]) {
      currentUser = savedUser;
      initApp();
    }
  }

  boot();
})();
