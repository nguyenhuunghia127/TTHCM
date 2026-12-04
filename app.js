(() => {
  'use strict';

  const DATA = window.TTHCM_DATA;
  if (!DATA) {
    document.body.innerHTML = '<div style="padding:40px;font-family:sans-serif">Không tải được dữ liệu <code>data.js</code>.</div>';
    return;
  }

  const ALL_MCQS = DATA.chapters.flatMap((c) => c.questions);
  const STORAGE_KEY = 'tthcm_study_state_v1';

  // --- Helpers ---
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeVi(str) {
    return String(str ?? '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function matchesQuery(haystack, query) {
    if (!query) return true;
    return normalizeVi(haystack).includes(normalizeVi(query));
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function formatTime(totalSeconds) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  // Deterministic option order or shuffled order per question
  const shuffledOptionCache = new Map();
  function getDisplayOptions(q, shouldShuffle) {
    if (!shouldShuffle) {
      return q.options.map((o) => ({ ...o, displayLabel: o.label }));
    }
    if (!shuffledOptionCache.has(q.id)) {
      const letters = ['A', 'B', 'C', 'D'];
      const shuffled = shuffleArray(q.options).map((o, idx) => ({
        ...o,
        displayLabel: letters[idx] || o.label,
      }));
      shuffledOptionCache.set(q.id, shuffled);
    }
    return shuffledOptionCache.get(q.id);
  }

  // --- Persisted State ---
  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          theme: parsed.theme || 'light',
          mcqStatus: parsed.mcqStatus || {},       // { [id]: 'correct' | 'wrong' }
          mcqLastChoice: parsed.mcqLastChoice || {}, // { [id]: originalLabel }
          mcqAttempts: parsed.mcqAttempts || 0,
          mcqCorrectCount: parsed.mcqCorrectCount || 0,
          starred: parsed.starred || {},           // { [id]: true }
          shortMastered: parsed.shortMastered || {}, // { [id]: true }
          essayMastered: parsed.essayMastered || {}, // { [id]: true }
          essayDrafts: parsed.essayDrafts || {},     // { [id]: string }
        };
      }
    } catch (_) {}
    return {
      theme: 'light',
      mcqStatus: {},
      mcqLastChoice: {},
      mcqAttempts: 0,
      mcqCorrectCount: 0,
      starred: {},
      shortMastered: {},
      essayMastered: {},
      essayDrafts: {},
    };
  }

  let state = loadState();
  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  // --- Runtime UI State ---
  const ui = {
    activeTab: 'overview',
    mcqMode: 'practice', // 'practice' | 'exam'
    mcqChapter: 'all',
    mcqStatusFilter: 'all',
    mcqSearch: '',
    mcqSingleView: true,
    mcqShuffleOptions: false,
    mcqShowAnswerKey: false,
    mcqOrderIds: ALL_MCQS.map((q) => q.id),
    mcqFocusIdx: 0,

    // Exam state
    examPhase: 'setup', // 'setup' | 'active' | 'result'
    examChapters: [1, 2, 3, 4, 5, 6],
    examCount: 30,
    examMinutes: 20,
    examShuffleOpts: true,
    examQuestions: [],
    examAnswers: {}, // { [qId]: originalLabel }
    examSecondsLeft: 0,
    examElapsedSeconds: 0,
    examTimerId: null,

    // Short answers state
    shortMode: 'flashcard', // 'flashcard' | 'typecheck' | 'list'
    shortStatusFilter: 'all',
    shortSearch: '',
    shortOrderIds: DATA.shortAnswers.map((s) => s.id),
    shortFocusIdx: 0,
    shortFlipped: false,
    shortUserDraft: '',
    shortRevealMap: {},
    shortTypeCheckMap: {}, // { [id]: { input, checked } }

    // Essay state
    essayIdx: 0,
    essayMode: 'full', // 'full' | 'recall' | 'scratchpad'
    essayRevealedLines: {}, // { [`${id}_${lineIdx}`]: true }

    // Global Search
    globalQuery: '',
    globalType: 'all',
  };

  // --- Theme ---
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    const btn = document.getElementById('themeToggle');
    if (btn) btn.textContent = state.theme === 'dark' ? '☀️' : '🌙';
  }

  // --- Navigation ---
  function switchTab(tabName) {
    ui.activeTab = tabName;
    document.querySelectorAll('.nav-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${tabName}`);
    });
    renderCurrentTab();
  }

  function renderCurrentTab() {
    updateGlobalProgress();
    if (ui.activeTab === 'overview') renderOverview();
    else if (ui.activeTab === 'mcq') renderMcq();
    else if (ui.activeTab === 'short') renderShort();
    else if (ui.activeTab === 'essay') renderEssay();
    else if (ui.activeTab === 'search') renderGlobalSearch();
  }

  function updateGlobalProgress() {
    const mcqDone = ALL_MCQS.filter((q) => state.mcqStatus[q.id] === 'correct').length;
    const shortDone = DATA.shortAnswers.filter((s) => state.shortMastered[s.id]).length;
    const essayDone = DATA.essays.filter((e) => state.essayMastered[e.id]).length;
    const totalDone = mcqDone + shortDone + essayDone;
    const total = ALL_MCQS.length + DATA.shortAnswers.length + DATA.essays.length; // 135
    const pct = Math.round((totalDone / total) * 100);

    const pill = document.getElementById('globalProgressText');
    if (pill) pill.textContent = `${totalDone} / ${total}`;

    const pctEl = document.getElementById('overallPct');
    const ringEl = document.getElementById('overallRingFill');
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (ringEl) {
      const circumference = 326.73;
      ringEl.style.strokeDashoffset = String(circumference * (1 - totalDone / total));
    }
  }

  // --- TAB 1: OVERVIEW ---
  function renderOverview() {
    const mcqCorrect = ALL_MCQS.filter((q) => state.mcqStatus[q.id] === 'correct').length;
    const mcqWrong = ALL_MCQS.filter((q) => state.mcqStatus[q.id] === 'wrong').length;
    const shortDone = DATA.shortAnswers.filter((s) => state.shortMastered[s.id]).length;
    const essayDone = DATA.essays.filter((e) => state.essayMastered[e.id]).length;

    document.getElementById('kpiMcqCorrect').textContent = `${mcqCorrect} / ${ALL_MCQS.length}`;
    const accEl = document.getElementById('kpiMcqAccuracy');
    if (state.mcqAttempts > 0) {
      const acc = Math.round((state.mcqCorrectCount / state.mcqAttempts) * 100);
      accEl.textContent = `Độ chính xác ${acc}% qua ${state.mcqAttempts} lượt chọn`;
    } else {
      accEl.textContent = 'Chưa có lượt làm bài';
    }

    document.getElementById('kpiMcqWrong').textContent = String(mcqWrong);
    document.getElementById('kpiShortMastered').textContent = `${shortDone} / ${DATA.shortAnswers.length}`;
    document.getElementById('kpiEssayMastered').textContent = `${essayDone} / ${DATA.essays.length}`;

    const grid = document.getElementById('chapterGrid');
    grid.innerHTML = DATA.chapters
      .map((chap) => {
        const correctInChap = chap.questions.filter((q) => state.mcqStatus[q.id] === 'correct').length;
        const pct = Math.round((correctInChap / chap.questions.length) * 100);
        return `
          <div class="chapter-card">
            <div>
              <div class="chapter-head">
                <div>
                  <div class="chapter-num">Chương ${chap.chapter}</div>
                  <div class="chapter-subtitle">${escapeHtml(chap.subtitle)}</div>
                </div>
                <div class="chapter-stat">${correctInChap}/${chap.questions.length}</div>
              </div>
            </div>
            <div>
              <div class="bar-track" style="margin-bottom:12px;">
                <div class="bar-fill" style="width:${pct}%"></div>
              </div>
              <div class="chapter-actions">
                <button class="btn btn-outline btn-sm" data-chap-practice="${chap.chapter}">Luyện tập</button>
                <button class="btn btn-primary btn-sm" data-chap-exam="${chap.chapter}">Thi thử</button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-chap-practice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.mcqMode = 'practice';
        ui.mcqChapter = btn.dataset.chapPractice;
        ui.mcqStatusFilter = 'all';
        ui.mcqFocusIdx = 0;
        document.getElementById('mcqChapterFilter').value = ui.mcqChapter;
        document.getElementById('mcqStatusFilter').value = 'all';
        switchTab('mcq');
      });
    });

    grid.querySelectorAll('[data-chap-exam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cNum = Number(btn.dataset.chapExam);
        ui.mcqMode = 'exam';
        ui.examPhase = 'setup';
        ui.examChapters = [cNum];
        ui.examCount = 15;
        ui.examMinutes = 15;
        switchTab('mcq');
      });
    });
  }

  // --- TAB 2: MCQ ---
  function getFilteredMcqs() {
    const byId = new Map(ALL_MCQS.map((q) => [q.id, q]));
    return ui.mcqOrderIds
      .map((id) => byId.get(id))
      .filter((q) => {
        if (!q) return false;
        if (ui.mcqChapter !== 'all' && String(q.chapter) !== String(ui.mcqChapter)) return false;
        const st = state.mcqStatus[q.id];
        if (ui.mcqStatusFilter === 'unanswered' && st) return false;
        if (ui.mcqStatusFilter === 'wrong' && st !== 'wrong') return false;
        if (ui.mcqStatusFilter === 'correct' && st !== 'correct') return false;
        if (ui.mcqStatusFilter === 'starred' && !state.starred[q.id]) return false;
        if (ui.mcqSearch) {
          const combined = `${q.question} ${q.options.map((o) => o.text).join(' ')}`;
          if (!matchesQuery(combined, ui.mcqSearch)) return false;
        }
        return true;
      });
  }

  function renderMcq() {
    document.getElementById('mcqModePracticeBtn').classList.toggle('active', ui.mcqMode === 'practice');
    document.getElementById('mcqModeExamBtn').classList.toggle('active', ui.mcqMode === 'exam');

    const pControls = document.getElementById('mcqPracticeControls');
    const pSubbar = document.getElementById('mcqPracticeSubbar');
    const pContainer = document.getElementById('mcqPracticeContainer');
    const eContainer = document.getElementById('mcqExamContainer');

    if (ui.mcqMode === 'practice') {
      pControls.classList.remove('hidden');
      pSubbar.classList.remove('hidden');
      pContainer.classList.remove('hidden');
      eContainer.classList.add('hidden');
      renderMcqPractice();
    } else {
      pControls.classList.add('hidden');
      pSubbar.classList.add('hidden');
      pContainer.classList.add('hidden');
      eContainer.classList.remove('hidden');
      renderMcqExam();
    }
  }

  function buildMcqCardHtml(q, indexInList, totalCount) {
    const chosen = state.mcqLastChoice[q.id];
    const isStarred = !!state.starred[q.id];
    const status = state.mcqStatus[q.id];
    const opts = getDisplayOptions(q, ui.mcqShuffleOptions);
    const revealAll = ui.mcqShowAnswerKey;

    let statusBadge = '<span class="badge">Chưa làm</span>';
    if (status === 'correct') statusBadge = '<span class="badge success">Đúng ✓</span>';
    else if (status === 'wrong') statusBadge = '<span class="badge danger">Sai ✕</span>';

    const optsHtml = opts
      .map((opt) => {
        let cls = 'opt-btn';
        if (chosen) {
          if (opt.label === q.correct) cls += ' correct';
          else if (opt.label === chosen) cls += ' wrong';
        } else if (revealAll && opt.label === q.correct) {
          cls += ' correct';
        }
        return `
          <button class="${cls}" data-q-id="${q.id}" data-opt-label="${opt.label}">
            <span class="opt-letter">${opt.displayLabel}</span>
            <span>${escapeHtml(opt.text)}</span>
          </button>
        `;
      })
      .join('');

    const navFooter = ui.mcqSingleView
      ? `
        <div class="q-footer">
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-outline btn-sm" id="btnPrevMcq" ${indexInList <= 0 ? 'disabled' : ''}>← Câu trước</button>
            <button class="btn btn-primary btn-sm" id="btnNextMcq" ${indexInList >= totalCount - 1 ? 'disabled' : ''}>Câu tiếp →</button>
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            ${chosen ? `<button class="btn btn-ghost btn-sm" data-retry-q="${q.id}">↺ Làm lại câu này</button>` : ''}
          </div>
        </div>
      `
      : chosen
      ? `
        <div class="q-footer">
          <span style="font-size:13px;color:var(--text-muted)">
            ${chosen === q.correct ? 'Chính xác!' : `Đáp án đúng là ${opts.find((o) => o.label === q.correct)?.displayLabel || q.correct}.`}
          </span>
          <button class="btn btn-ghost btn-sm" data-retry-q="${q.id}">↺ Làm lại câu này</button>
        </div>
      `
      : '';

    return `
      <div class="q-card">
        <div class="q-meta">
          <div class="q-badges">
            <span class="badge primary">Chương ${q.chapter} • Câu ${q.num}</span>
            <span class="badge">${escapeHtml(q.points)}</span>
            ${statusBadge}
          </div>
          <button class="star-btn ${isStarred ? 'starred' : ''}" data-star-id="${q.id}">
            ${isStarred ? '⭐ Đã lưu' : '☆ Đánh dấu'}
          </button>
        </div>
        <p class="q-text">${escapeHtml(q.question)}</p>
        <div class="options-list">${optsHtml}</div>
        ${navFooter}
      </div>
    `;
  }

  function renderMcqPractice() {
    const filtered = getFilteredMcqs();
    document.getElementById('mcqFilteredCount').textContent = `${filtered.length} câu`;
    const container = document.getElementById('mcqPracticeContainer');

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p>Không có câu hỏi nào khớp bộ lọc hiện tại.</p>
          <button class="btn btn-outline btn-sm" id="btnClearMcqFilters">Xóa bộ lọc</button>
        </div>
      `;
      document.getElementById('btnClearMcqFilters')?.addEventListener('click', () => {
        ui.mcqChapter = 'all';
        ui.mcqStatusFilter = 'all';
        ui.mcqSearch = '';
        document.getElementById('mcqChapterFilter').value = 'all';
        document.getElementById('mcqStatusFilter').value = 'all';
        document.getElementById('mcqSearchInput').value = '';
        renderMcqPractice();
      });
      return;
    }

    if (ui.mcqFocusIdx >= filtered.length) ui.mcqFocusIdx = filtered.length - 1;
    if (ui.mcqFocusIdx < 0) ui.mcqFocusIdx = 0;

    if (ui.mcqSingleView) {
      const q = filtered[ui.mcqFocusIdx];
      const paletteHtml = filtered
        .map((item, idx) => {
          const st = state.mcqStatus[item.id];
          const cls = ['pal-dot', idx === ui.mcqFocusIdx ? 'current' : '', st || ''].filter(Boolean).join(' ');
          return `<button class="${cls}" data-jump-idx="${idx}" title="Chương ${item.chapter} - Câu ${item.num}">${idx + 1}</button>`;
        })
        .join('');

      container.innerHTML = `
        <div class="mcq-focus-layout">
          <div>
            ${buildMcqCardHtml(q, ui.mcqFocusIdx, filtered.length)}
          </div>
          <aside class="palette-card">
            <div class="palette-title">
              <span>Bảng câu hỏi (${ui.mcqFocusIdx + 1}/${filtered.length})</span>
              <button class="btn btn-ghost btn-sm" id="btnClearFilteredHistory" title="Xóa lịch sử làm bài của các câu đang lọc">Làm lại</button>
            </div>
            <div class="palette-grid">${paletteHtml}</div>
          </aside>
        </div>
      `;
    } else {
      container.innerHTML = filtered.map((q, idx) => buildMcqCardHtml(q, idx, filtered.length)).join('');
    }

    bindMcqPracticeEvents(container, filtered);
  }

  function handleMcqPick(qId, optLabel) {
    const q = ALL_MCQS.find((x) => x.id === qId);
    if (!q) return;
    const isCorrect = optLabel === q.correct;
    state.mcqLastChoice[qId] = optLabel;
    state.mcqStatus[qId] = isCorrect ? 'correct' : 'wrong';
    state.mcqAttempts += 1;
    if (isCorrect) state.mcqCorrectCount += 1;
    saveState();
    updateGlobalProgress();
    renderMcqPractice();
  }

  function bindMcqPracticeEvents(container, filtered) {
    container.querySelectorAll('.opt-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleMcqPick(btn.dataset.qId, btn.dataset.optLabel);
      });
    });

    container.querySelectorAll('[data-star-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.starId;
        if (state.starred[id]) delete state.starred[id];
        else state.starred[id] = true;
        saveState();
        renderMcqPractice();
      });
    });

    container.querySelectorAll('[data-retry-q]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.retryQ;
        delete state.mcqLastChoice[id];
        delete state.mcqStatus[id];
        saveState();
        updateGlobalProgress();
        renderMcqPractice();
      });
    });

    container.querySelectorAll('[data-jump-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.mcqFocusIdx = Number(btn.dataset.jumpIdx);
        renderMcqPractice();
      });
    });

    document.getElementById('btnPrevMcq')?.addEventListener('click', () => {
      if (ui.mcqFocusIdx > 0) {
        ui.mcqFocusIdx--;
        renderMcqPractice();
      }
    });

    document.getElementById('btnNextMcq')?.addEventListener('click', () => {
      if (ui.mcqFocusIdx < filtered.length - 1) {
        ui.mcqFocusIdx++;
        renderMcqPractice();
      }
    });

    document.getElementById('btnClearFilteredHistory')?.addEventListener('click', () => {
      filtered.forEach((item) => {
        delete state.mcqLastChoice[item.id];
        delete state.mcqStatus[item.id];
      });
      saveState();
      updateGlobalProgress();
      renderMcqPractice();
    });
  }

  // --- EXAM MODE ---
  function stopExamTimer() {
    if (ui.examTimerId) {
      clearInterval(ui.examTimerId);
      ui.examTimerId = null;
    }
  }

  function renderMcqExam() {
    const container = document.getElementById('mcqExamContainer');
    if (ui.examPhase === 'setup') {
      stopExamTimer();
      const chapChecks = DATA.chapters
        .map((c) => {
          const checked = ui.examChapters.includes(c.chapter) ? 'checked' : '';
          return `
            <label class="toggle-chip" style="justify-content:flex-start;">
              <input type="checkbox" class="exam-chap-cb" value="${c.chapter}" ${checked} />
              <span>Chương ${c.chapter} (15)</span>
            </label>
          `;
        })
        .join('');

      container.innerHTML = `
        <div class="exam-setup-card">
          <h3 style="margin-top:0;">Thiết lập bài thi thử Trắc nghiệm</h3>
          <p style="color:var(--text-muted);margin-bottom:16px;">
            Hệ thống lấy ngẫu nhiên câu hỏi từ các chương bạn chọn, chấm điểm thang 10 và tự động lưu các câu sai vào mục ôn tập.
          </p>

          <div class="field-group">
            <label>Phạm vi chương</label>
            <div class="chapter-check-grid">${chapChecks}</div>
          </div>

          <div class="setup-grid">
            <div class="field-group">
              <label for="examCountSelect">Số lượng câu hỏi</label>
              <select id="examCountSelect" class="select-input">
                <option value="15" ${ui.examCount === 15 ? 'selected' : ''}>15 câu</option>
                <option value="30" ${ui.examCount === 30 ? 'selected' : ''}>30 câu</option>
                <option value="45" ${ui.examCount === 45 ? 'selected' : ''}>45 câu</option>
                <option value="60" ${ui.examCount === 60 ? 'selected' : ''}>60 câu</option>
                <option value="90" ${ui.examCount === 90 ? 'selected' : ''}>Tất cả (tối đa 90 câu)</option>
              </select>
            </div>
            <div class="field-group">
              <label for="examTimeSelect">Thời gian làm bài</label>
              <select id="examTimeSelect" class="select-input">
                <option value="0" ${ui.examMinutes === 0 ? 'selected' : ''}>Không giới hạn thời gian</option>
                <option value="15" ${ui.examMinutes === 15 ? 'selected' : ''}>15 phút</option>
                <option value="20" ${ui.examMinutes === 20 ? 'selected' : ''}>20 phút</option>
                <option value="30" ${ui.examMinutes === 30 ? 'selected' : ''}>30 phút</option>
                <option value="45" ${ui.examMinutes === 45 ? 'selected' : ''}>45 phút</option>
              </select>
            </div>
          </div>

          <label class="toggle-chip" style="margin-bottom:18px;">
            <input type="checkbox" id="examShuffleCb" ${ui.examShuffleOpts ? 'checked' : ''} />
            <span>Trộn thứ tự đáp án A/B/C/D</span>
          </label>

          <div style="display:flex;gap:10px;justify-content:flex-end;">
            <button class="btn btn-primary" id="btnStartExam">Bắt đầu làm bài →</button>
          </div>
        </div>
      `;

      container.querySelectorAll('.exam-chap-cb').forEach((cb) => {
        cb.addEventListener('change', () => {
          ui.examChapters = Array.from(container.querySelectorAll('.exam-chap-cb:checked')).map((el) => Number(el.value));
        });
      });
      document.getElementById('examCountSelect').addEventListener('change', (e) => {
        ui.examCount = Number(e.target.value);
      });
      document.getElementById('examTimeSelect').addEventListener('change', (e) => {
        ui.examMinutes = Number(e.target.value);
      });
      document.getElementById('examShuffleCb').addEventListener('change', (e) => {
        ui.examShuffleOpts = e.target.checked;
      });

      document.getElementById('btnStartExam').addEventListener('click', startExam);
    } else if (ui.examPhase === 'active') {
      renderActiveExam(container);
    } else if (ui.examPhase === 'result') {
      renderExamResult(container);
    }
  }

  function startExam() {
    if (ui.examChapters.length === 0) {
      alert('Vui lòng chọn ít nhất 1 chương để thi thử!');
      return;
    }
    const pool = ALL_MCQS.filter((q) => ui.examChapters.includes(q.chapter));
    const chosen = shuffleArray(pool).slice(0, Math.min(ui.examCount, pool.length));
    shuffledOptionCache.clear();
    ui.examQuestions = chosen;
    ui.examAnswers = {};
    ui.examElapsedSeconds = 0;
    ui.examSecondsLeft = ui.examMinutes > 0 ? ui.examMinutes * 60 : 0;
    ui.examPhase = 'active';

    stopExamTimer();
    ui.examTimerId = setInterval(() => {
      ui.examElapsedSeconds += 1;
      if (ui.examMinutes > 0) {
        ui.examSecondsLeft -= 1;
        const timerEl = document.getElementById('examTimerDisplay');
        if (timerEl) timerEl.textContent = formatTime(Math.max(0, ui.examSecondsLeft));
        if (ui.examSecondsLeft <= 0) {
          submitExam();
        }
      } else {
        const timerEl = document.getElementById('examTimerDisplay');
        if (timerEl) timerEl.textContent = formatTime(ui.examElapsedSeconds);
      }
    }, 1000);

    renderMcqExam();
  }

  function submitExam() {
    stopExamTimer();
    ui.examQuestions.forEach((q) => {
      const picked = ui.examAnswers[q.id];
      if (picked) {
        const ok = picked === q.correct;
        state.mcqLastChoice[q.id] = picked;
        state.mcqStatus[q.id] = ok ? 'correct' : 'wrong';
        state.mcqAttempts += 1;
        if (ok) state.mcqCorrectCount += 1;
      }
    });
    saveState();
    updateGlobalProgress();
    ui.examPhase = 'result';
    renderMcqExam();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function renderActiveExam(container) {
    const answeredCount = Object.keys(ui.examAnswers).length;
    const total = ui.examQuestions.length;
    const timerText = ui.examMinutes > 0 ? formatTime(ui.examSecondsLeft) : formatTime(ui.examElapsedSeconds);

    const cardsHtml = ui.examQuestions
      .map((q, idx) => {
        const opts = getDisplayOptions(q, ui.examShuffleOpts);
        const picked = ui.examAnswers[q.id];
        return `
          <div class="q-card" id="exam-q-${idx}">
            <div class="q-meta">
              <div class="q-badges">
                <span class="badge primary">Câu ${idx + 1} / ${total}</span>
                <span class="badge">Chương ${q.chapter} • Câu gốc ${q.num}</span>
              </div>
            </div>
            <p class="q-text">${escapeHtml(q.question)}</p>
            <div class="options-list">
              ${opts
                .map(
                  (opt) => `
                  <button class="opt-btn ${picked === opt.label ? 'selected' : ''}" data-exam-qid="${q.id}" data-exam-opt="${opt.label}">
                    <span class="opt-letter">${opt.displayLabel}</span>
                    <span>${escapeHtml(opt.text)}</span>
                  </button>
                `
                )
                .join('')}
            </div>
          </div>
        `;
      })
      .join('');

    const paletteHtml = ui.examQuestions
      .map((q, idx) => {
        const ans = ui.examAnswers[q.id] ? 'answered' : '';
        return `<button class="pal-dot ${ans}" data-scroll-exam="${idx}">${idx + 1}</button>`;
      })
      .join('');

    container.innerHTML = `
      <div class="exam-sticky-bar">
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
          <span>Đã chọn: <strong id="examAnsweredCount">${answeredCount} / ${total}</strong></span>
          <span class="exam-timer" id="examTimerDisplay">${timerText}</span>
        </div>
        <div style="display:flex;gap:8px;">
          <button class="btn btn-outline btn-sm" id="btnCancelExam">Thoát</button>
          <button class="btn btn-primary btn-sm" id="btnSubmitExam">Nộp bài &amp; Chấm điểm</button>
        </div>
      </div>

      <div class="mcq-focus-layout">
        <div>${cardsHtml}</div>
        <aside class="palette-card">
          <div class="palette-title"><span>Danh sách câu</span><span>${answeredCount}/${total}</span></div>
          <div class="palette-grid">${paletteHtml}</div>
        </aside>
      </div>
    `;

    container.querySelectorAll('[data-exam-qid]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const qId = btn.dataset.examQid;
        const opt = btn.dataset.examOpt;
        ui.examAnswers[qId] = opt;
        renderActiveExam(container);
      });
    });

    container.querySelectorAll('[data-scroll-exam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = document.getElementById(`exam-q-${btn.dataset.scrollExam}`);
        target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });

    document.getElementById('btnCancelExam').addEventListener('click', () => {
      if (confirm('Bạn có chắc muốn thoát bài thi thử hiện tại?')) {
        stopExamTimer();
        ui.examPhase = 'setup';
        renderMcqExam();
      }
    });

    document.getElementById('btnSubmitExam').addEventListener('click', () => {
      const missing = total - Object.keys(ui.examAnswers).length;
      if (missing > 0 && !confirm(`Bạn còn ${missing} câu chưa chọn. Vẫn nộp bài?`)) return;
      submitExam();
    });
  }

  function renderExamResult(container) {
    const total = ui.examQuestions.length;
    let correct = 0;
    let wrong = 0;
    let blank = 0;
    ui.examQuestions.forEach((q) => {
      const p = ui.examAnswers[q.id];
      if (!p) blank++;
      else if (p === q.correct) correct++;
      else wrong++;
    });
    const score10 = ((correct / total) * 10).toFixed(2);

    const reviewHtml = ui.examQuestions
      .map((q, idx) => {
        const picked = ui.examAnswers[q.id];
        const opts = getDisplayOptions(q, ui.examShuffleOpts);
        const isOk = picked === q.correct;
        const badge = !picked
          ? '<span class="badge">Bỏ trống</span>'
          : isOk
          ? '<span class="badge success">Đúng ✓</span>'
          : '<span class="badge danger">Sai ✕</span>';

        return `
          <div class="q-card">
            <div class="q-meta">
              <div class="q-badges">
                <span class="badge primary">Câu ${idx + 1} (Chương ${q.chapter} • #${q.num})</span>
                ${badge}
              </div>
            </div>
            <p class="q-text">${escapeHtml(q.question)}</p>
            <div class="options-list">
              ${opts
                .map((opt) => {
                  let cls = 'opt-btn';
                  if (opt.label === q.correct) cls += ' correct';
                  else if (picked === opt.label) cls += ' wrong';
                  return `
                    <button class="${cls}" disabled>
                      <span class="opt-letter">${opt.displayLabel}</span>
                      <span>${escapeHtml(opt.text)}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
          </div>
        `;
      })
      .join('');

    container.innerHTML = `
      <div class="exam-result-card">
        <div class="score-banner">
          <div class="score-big">${score10}<span style="font-size:18px;color:var(--text-muted)"> / 10</span></div>
          <div>
            <h3 style="margin:0 0 6px;">Kết quả bài thi thử</h3>
            <p style="margin:0;color:var(--text-muted);">
              Đúng <strong>${correct}</strong> • Sai <strong>${wrong}</strong> • Bỏ trống <strong>${blank}</strong> • Thời gian: <strong>${formatTime(ui.examElapsedSeconds)}</strong>
            </p>
          </div>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button class="btn btn-primary" id="btnRetakeSetup">Thi lại bài mới</button>
          ${wrong > 0 ? `<button class="btn btn-accent" id="btnReviewWrongFromExam">Ôn ngay các câu sai</button>` : ''}
        </div>
      </div>
      ${reviewHtml}
    `;

    document.getElementById('btnRetakeSetup').addEventListener('click', () => {
      ui.examPhase = 'setup';
      renderMcqExam();
    });

    document.getElementById('btnReviewWrongFromExam')?.addEventListener('click', () => {
      ui.mcqMode = 'practice';
      ui.mcqChapter = 'all';
      ui.mcqStatusFilter = 'wrong';
      ui.mcqFocusIdx = 0;
      document.getElementById('mcqChapterFilter').value = 'all';
      document.getElementById('mcqStatusFilter').value = 'wrong';
      renderMcq();
    });
  }

  // --- TAB 3: SHORT ANSWERS ---
  function getFilteredShorts() {
    const byId = new Map(DATA.shortAnswers.map((s) => [s.id, s]));
    return ui.shortOrderIds
      .map((id) => byId.get(id))
      .filter((s) => {
        if (!s) return false;
        const m = !!state.shortMastered[s.id];
        if (ui.shortStatusFilter === 'mastered' && !m) return false;
        if (ui.shortStatusFilter === 'unmastered' && m) return false;
        if (ui.shortStatusFilter === 'starred' && !state.starred[s.id]) return false;
        if (ui.shortSearch && !matchesQuery(`${s.question} ${s.answer}`, ui.shortSearch)) return false;
        return true;
      });
  }

  function renderShort() {
    document.querySelectorAll('[data-short-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.shortMode === ui.shortMode);
    });
    const container = document.getElementById('shortContainer');
    const items = getFilteredShorts();

    if (items.length === 0) {
      container.innerHTML = `<div class="empty-state"><p>Không có câu trả lời ngắn nào khớp bộ lọc.</p></div>`;
      return;
    }

    if (ui.shortFocusIdx >= items.length) ui.shortFocusIdx = items.length - 1;
    if (ui.shortFocusIdx < 0) ui.shortFocusIdx = 0;

    if (ui.shortMode === 'flashcard') {
      const s = items[ui.shortFocusIdx];
      const isMastered = !!state.shortMastered[s.id];
      const isStarred = !!state.starred[s.id];

      container.innerHTML = `
        <div class="flashcard-wrap">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <span class="counter-badge">Thẻ ${ui.shortFocusIdx + 1} / ${items.length} (Câu gốc #${s.num})</span>
            <div style="display:flex;gap:8px;">
              <button class="star-btn ${isStarred ? 'starred' : ''}" id="btnShortStar">${isStarred ? '⭐ Đã lưu' : '☆ Đánh dấu'}</button>
              <span class="badge ${isMastered ? 'success' : ''}">${isMastered ? 'Đã thuộc ✓' : 'Chưa thuộc'}</span>
            </div>
          </div>

          <div class="flashcard">
            <div>
              <p class="flashcard-q">${escapeHtml(s.question)}</p>
            </div>

            ${
              !ui.shortFlipped
                ? `
                  <div>
                    <textarea class="textarea-input" id="shortFlashDraft" placeholder="Thử tự nhẩm hoặc gõ nhanh ý trả lời của bạn trước khi lật thẻ...">${escapeHtml(ui.shortUserDraft)}</textarea>
                    <div style="margin-top:12px;display:flex;justify-content:center;">
                      <button class="btn btn-primary" id="btnFlipShort">Lật xem đáp án (Space)</button>
                    </div>
                  </div>
                `
                : `
                  <div>
                    <div class="flashcard-answer-box">
                      <div class="flashcard-answer-label">Đáp án chuẩn</div>
                      <div>${escapeHtml(s.answer)}</div>
                    </div>
                    ${
                      ui.shortUserDraft.trim()
                        ? `
                          <div class="short-answer-reveal" style="border-left-color:var(--info);margin-top:10px;">
                            <strong>Câu bạn vừa gõ:</strong> ${escapeHtml(ui.shortUserDraft)}
                          </div>
                        `
                        : ''
                    }
                    <div style="margin-top:16px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                      <button class="btn btn-outline btn-sm" id="btnFlipShort">Ẩn đáp án</button>
                      <div style="display:flex;gap:8px;">
                        <button class="btn btn-outline btn-sm" id="btnMarkUnmastered">🔁 Cần ôn lại</button>
                        <button class="btn btn-success btn-sm" id="btnMarkMastered">✅ Đã thuộc</button>
                      </div>
                    </div>
                  </div>
                `
            }

            <div class="q-footer" style="margin-top:0;">
              <button class="btn btn-outline btn-sm" id="btnPrevShort" ${ui.shortFocusIdx <= 0 ? 'disabled' : ''}>← Trước</button>
              <button class="btn btn-primary btn-sm" id="btnNextShort" ${ui.shortFocusIdx >= items.length - 1 ? 'disabled' : ''}>Tiếp →</button>
            </div>
          </div>
        </div>
      `;

      document.getElementById('shortFlashDraft')?.addEventListener('input', (e) => {
        ui.shortUserDraft = e.target.value;
      });
      document.getElementById('btnFlipShort').addEventListener('click', () => {
        ui.shortFlipped = !ui.shortFlipped;
        renderShort();
      });
      document.getElementById('btnShortStar').addEventListener('click', () => {
        if (state.starred[s.id]) delete state.starred[s.id];
        else state.starred[s.id] = true;
        saveState();
        renderShort();
      });
      document.getElementById('btnMarkMastered')?.addEventListener('click', () => {
        state.shortMastered[s.id] = true;
        saveState();
        updateGlobalProgress();
        if (ui.shortFocusIdx < items.length - 1) ui.shortFocusIdx++;
        ui.shortFlipped = false;
        ui.shortUserDraft = '';
        renderShort();
      });
      document.getElementById('btnMarkUnmastered')?.addEventListener('click', () => {
        delete state.shortMastered[s.id];
        saveState();
        updateGlobalProgress();
        if (ui.shortFocusIdx < items.length - 1) ui.shortFocusIdx++;
        ui.shortFlipped = false;
        ui.shortUserDraft = '';
        renderShort();
      });
      document.getElementById('btnPrevShort').addEventListener('click', () => {
        if (ui.shortFocusIdx > 0) {
          ui.shortFocusIdx--;
          ui.shortFlipped = false;
          ui.shortUserDraft = '';
          renderShort();
        }
      });
      document.getElementById('btnNextShort').addEventListener('click', () => {
        if (ui.shortFocusIdx < items.length - 1) {
          ui.shortFocusIdx++;
          ui.shortFlipped = false;
          ui.shortUserDraft = '';
          renderShort();
        }
      });
    } else if (ui.shortMode === 'typecheck') {
      container.innerHTML = items
        .map((s) => {
          const entry = ui.shortTypeCheckMap[s.id] || { input: '', checked: false };
          const isMastered = !!state.shortMastered[s.id];
          let matchHtml = '';
          if (entry.checked) {
            const ansTokens = normalizeVi(s.answer).split(' ').filter((w) => w.length >= 2);
            const userNorm = normalizeVi(entry.input);
            const hits = ansTokens.filter((t) => userNorm.includes(t)).length;
            const pct = ansTokens.length ? Math.round((hits / ansTokens.length) * 100) : 0;
            matchHtml = `
              <div class="typecheck-compare">
                <div class="compare-box">
                  <strong>Bài làm của bạn (Khớp ~${pct}% từ khóa):</strong>
                  <p style="margin:6px 0 0;">${entry.input.trim() ? escapeHtml(entry.input) : '<em>(Trống)</em>'}</p>
                </div>
                <div class="compare-box" style="border-left:4px solid var(--success);">
                  <strong>Đáp án chuẩn:</strong>
                  <p style="margin:6px 0 0;">${escapeHtml(s.answer)}</p>
                </div>
              </div>
            `;
          }
          return `
            <div class="short-list-card">
              <div class="q-meta" style="margin-bottom:8px;">
                <div class="q-badges">
                  <span class="badge primary">Câu ${s.num}</span>
                  <span class="badge ${isMastered ? 'success' : ''}">${isMastered ? 'Đã thuộc ✓' : 'Chưa thuộc'}</span>
                </div>
                <button class="btn btn-outline btn-sm" data-toggle-mastered="${s.id}">
                  ${isMastered ? 'Bỏ đánh dấu thuộc' : 'Đánh dấu đã thuộc ✅'}
                </button>
              </div>
              <p style="font-weight:700;margin:0 0 10px;">${escapeHtml(s.question)}</p>
              <textarea class="textarea-input" style="min-height:70px;" data-tc-input="${s.id}" placeholder="Gõ câu trả lời của bạn...">${escapeHtml(entry.input)}</textarea>
              <div style="margin-top:8px;display:flex;gap:8px;">
                <button class="btn btn-primary btn-sm" data-tc-check="${s.id}">${entry.checked ? 'Kiểm tra lại' : 'Kiểm tra & So sánh'}</button>
              </div>
              ${matchHtml}
            </div>
          `;
        })
        .join('');

      container.querySelectorAll('[data-tc-input]').forEach((ta) => {
        ta.addEventListener('input', (e) => {
          const id = ta.dataset.tcInput;
          const prev = ui.shortTypeCheckMap[id] || { input: '', checked: false };
          ui.shortTypeCheckMap[id] = { ...prev, input: e.target.value };
        });
      });
      container.querySelectorAll('[data-tc-check]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.tcCheck;
          const prev = ui.shortTypeCheckMap[id] || { input: '', checked: false };
          ui.shortTypeCheckMap[id] = { ...prev, checked: true };
          renderShort();
        });
      });
      container.querySelectorAll('[data-toggle-mastered]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.toggleMastered;
          if (state.shortMastered[id]) delete state.shortMastered[id];
          else state.shortMastered[id] = true;
          saveState();
          updateGlobalProgress();
          renderShort();
        });
      });
    } else {
      // List mode
      const allOpen = items.every((s) => ui.shortRevealMap[s.id]);
      container.innerHTML = `
        <div class="subbar">
          <span class="counter-badge">${items.length} câu trả lời ngắn</span>
          <button class="btn btn-outline btn-sm" id="btnToggleAllShort">${allOpen ? 'Ẩn tất cả đáp án' : 'Hiện tất cả đáp án'}</button>
        </div>
        ${items
          .map((s) => {
            const open = !!ui.shortRevealMap[s.id];
            const isMastered = !!state.shortMastered[s.id];
            const isStarred = !!state.starred[s.id];
            return `
              <div class="short-list-card">
                <div class="q-meta" style="margin-bottom:8px;">
                  <div class="q-badges">
                    <span class="badge primary">Câu ${s.num}</span>
                    <span class="badge ${isMastered ? 'success' : ''}">${isMastered ? 'Đã thuộc ✓' : 'Chưa thuộc'}</span>
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button class="star-btn ${isStarred ? 'starred' : ''}" data-short-star="${s.id}">${isStarred ? '⭐' : '☆'}</button>
                    <button class="btn btn-outline btn-sm" data-short-master="${s.id}">${isMastered ? '✓ Đã thuộc' : 'Đánh dấu thuộc'}</button>
                    <button class="btn btn-primary btn-sm" data-short-reveal="${s.id}">${open ? 'Ẩn đáp án' : 'Xem đáp án'}</button>
                  </div>
                </div>
                <p style="font-weight:700;margin:0;">${escapeHtml(s.question)}</p>
                ${open ? `<div class="short-answer-reveal">${escapeHtml(s.answer)}</div>` : ''}
              </div>
            `;
          })
          .join('')}
      `;

      document.getElementById('btnToggleAllShort').addEventListener('click', () => {
        const nextVal = !allOpen;
        items.forEach((s) => {
          ui.shortRevealMap[s.id] = nextVal;
        });
        renderShort();
      });
      container.querySelectorAll('[data-short-reveal]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.shortReveal;
          ui.shortRevealMap[id] = !ui.shortRevealMap[id];
          renderShort();
        });
      });
      container.querySelectorAll('[data-short-master]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.shortMaster;
          if (state.shortMastered[id]) delete state.shortMastered[id];
          else state.shortMastered[id] = true;
          saveState();
          updateGlobalProgress();
          renderShort();
        });
      });
      container.querySelectorAll('[data-short-star]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.shortStar;
          if (state.starred[id]) delete state.starred[id];
          else state.starred[id] = true;
          saveState();
          renderShort();
        });
      });
    }
  }

  // --- TAB 4: ESSAY ---
  function formatPointPills(text) {
    return escapeHtml(text).replace(/\(([\d.]+\s*Points?)\)/gi, '<span class="point-pill">$1</span>');
  }

  function classifyEssayLine(line) {
    const trimmed = line.trim();
    if (trimmed.startsWith('*')) return { level: 1, text: trimmed };
    if (trimmed.startsWith('+') || !(/^\d+\.|^-|\(\d+\.\d+\s*Points?\)$/i.test(trimmed))) {
      // Check if it's a subheading ending with (0.500 Point) / (1.000 Point) without leading '+'
      if (!trimmed.startsWith('+') && /\(\d+\.\d+\s*Points?\)$/i.test(trimmed) && trimmed.length < 130) {
        return { level: 2, text: trimmed };
      }
      if (trimmed.startsWith('-')) return { level: 2, text: trimmed };
      return { level: 3, text: trimmed };
    }
    return { level: 2, text: trimmed };
  }

  function renderEssay() {
    const navList = document.getElementById('essayNavList');
    navList.innerHTML = DATA.essays
      .map((e, idx) => {
        const mastered = !!state.essayMastered[e.id];
        return `
          <button class="essay-nav-item ${idx === ui.essayIdx ? 'active' : ''}" data-essay-idx="${idx}">
            <div class="essay-nav-top">
              <span>Câu tự luận ${e.num}</span>
              <span>${mastered ? '✅ Đã thuộc' : ''}</span>
            </div>
            <div class="essay-nav-title">${escapeHtml(e.question)}</div>
          </button>
        `;
      })
      .join('');

    navList.querySelectorAll('[data-essay-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.essayIdx = Number(btn.dataset.essayIdx);
        renderEssay();
      });
    });

    document.querySelectorAll('[data-essay-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.essayMode === ui.essayMode);
    });

    const essay = DATA.essays[ui.essayIdx];
    const isMastered = !!state.essayMastered[essay.id];
    const topActions = document.getElementById('essayTopActions');
    topActions.innerHTML = `
      <button class="btn ${isMastered ? 'btn-success' : 'btn-outline'} btn-sm" id="btnToggleEssayMastered">
        ${isMastered ? '✅ Đã thuộc câu này' : 'Đánh dấu đã thuộc'}
      </button>
    `;
    document.getElementById('btnToggleEssayMastered').addEventListener('click', () => {
      if (state.essayMastered[essay.id]) delete state.essayMastered[essay.id];
      else state.essayMastered[essay.id] = true;
      saveState();
      updateGlobalProgress();
      renderEssay();
    });

    const content = document.getElementById('essayContent');
    const outlineHtml = essay.lines
      .map((line, lIdx) => {
        const { level, text } = classifyEssayLine(line);
        const key = `${essay.id}_${lIdx}`;
        const isRecallBlurred = ui.essayMode === 'recall' && level === 3 && !ui.essayRevealedLines[key];
        const cls = `essay-l${level}${isRecallBlurred ? ' recall-blur' : ''}`;
        return `<div class="${cls}" data-recall-key="${key}" title="${isRecallBlurred ? 'Nhấn để hiện ý chi tiết' : ''}">${formatPointPills(text)}</div>`;
      })
      .join('');

    if (ui.essayMode === 'scratchpad') {
      const draft = state.essayDrafts[essay.id] || '';
      content.innerHTML = `
        <div class="essay-card">
          <h3 class="essay-question-title">Câu ${essay.num}: ${escapeHtml(essay.question)}</h3>
          <div style="margin-bottom:14px;">
            <label style="display:block;font-weight:700;margin-bottom:6px;">Dàn ý tự viết của bạn (tự động lưu):</label>
            <textarea class="textarea-input" id="essayDraftInput" style="min-height:190px;" placeholder="Gõ lại các luận điểm chính, trích dẫn và phần liên hệ bản thân...">${escapeHtml(draft)}</textarea>
          </div>
          <details>
            <summary class="btn btn-primary btn-sm" style="display:inline-flex;">Hiện / Ẩn đáp án chuẩn để đối chiếu</summary>
            <div class="essay-outline" style="margin-top:16px;">${outlineHtml}</div>
          </details>
        </div>
      `;
      document.getElementById('essayDraftInput').addEventListener('input', (e) => {
        state.essayDrafts[essay.id] = e.target.value;
        saveState();
      });
    } else {
      content.innerHTML = `
        <div class="essay-card">
          <h3 class="essay-question-title">Câu ${essay.num}: ${escapeHtml(essay.question)}</h3>
          ${
            ui.essayMode === 'recall'
              ? '<p style="font-size:13px;color:var(--text-muted);margin-top:0;">💡 Chế độ che ý chi tiết: Nhấn vào phần bị làm mờ để kiểm tra trí nhớ từng luận điểm.</p>'
              : ''
          }
          <div class="essay-outline">${outlineHtml}</div>
        </div>
      `;

      if (ui.essayMode === 'recall') {
        content.querySelectorAll('.recall-blur').forEach((el) => {
          el.addEventListener('click', () => {
            ui.essayRevealedLines[el.dataset.recallKey] = true;
            el.classList.add('revealed');
            el.classList.remove('recall-blur');
          });
        });
      }
    }
  }

  // --- TAB 5: GLOBAL SEARCH ---
  function renderGlobalSearch() {
    document.querySelectorAll('[data-search-type]').forEach((b) => {
      b.classList.toggle('active', b.dataset.searchType === ui.globalType);
    });

    const container = document.getElementById('globalSearchResults');
    const q = ui.globalQuery.trim();
    const results = [];

    if (ui.globalType === 'all' || ui.globalType === 'mcq') {
      ALL_MCQS.forEach((item) => {
        const hay = `${item.question} ${item.options.map((o) => o.text).join(' ')}`;
        if (matchesQuery(hay, q)) {
          const correctOpt = item.options.find((o) => o.label === item.correct);
          results.push({
            type: 'Trắc nghiệm',
            badgeCls: 'primary',
            meta: `Chương ${item.chapter} • Câu ${item.num}`,
            title: item.question,
            answer: `${item.correct}. ${correctOpt ? correctOpt.text : ''}`,
          });
        }
      });
    }

    if (ui.globalType === 'all' || ui.globalType === 'short') {
      DATA.shortAnswers.forEach((item) => {
        if (matchesQuery(`${item.question} ${item.answer}`, q)) {
          results.push({
            type: 'Trả lời ngắn',
            badgeCls: 'accent',
            meta: `Câu ${item.num}`,
            title: item.question,
            answer: item.answer,
          });
        }
      });
    }

    if (ui.globalType === 'all' || ui.globalType === 'essay') {
      DATA.essays.forEach((item) => {
        if (matchesQuery(`${item.question} ${item.lines.join(' ')}`, q)) {
          results.push({
            type: 'Tự luận',
            badgeCls: 'success',
            meta: `Câu ${item.num}`,
            title: item.question,
            answer: item.lines.slice(0, 4).join(' • ') + (item.lines.length > 4 ? ' ...' : ''),
          });
        }
      });
    }

    if (results.length === 0) {
      container.innerHTML = `<div class="empty-state">Không tìm thấy kết quả nào cho "<strong>${escapeHtml(q)}</strong>".</div>`;
      return;
    }

    container.innerHTML = `
      <div class="subbar">
        <span class="counter-badge">Tìm thấy ${results.length} kết quả</span>
      </div>
      ${results
        .map(
          (r) => `
          <div class="short-list-card">
            <div class="q-meta" style="margin-bottom:8px;">
              <div class="q-badges">
                <span class="badge ${r.badgeCls}">${r.type}</span>
                <span class="badge">${r.meta}</span>
              </div>
            </div>
            <p style="font-weight:700;margin:0;">${escapeHtml(r.title)}</p>
            <div class="short-answer-reveal">${escapeHtml(r.answer)}</div>
          </div>
        `
        )
        .join('')}
    `;
  }

  // --- Wire Static Controls ---
  function initEventListeners() {
    document.getElementById('brandHome').addEventListener('click', () => switchTab('overview'));

    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    document.getElementById('themeToggle').addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      saveState();
      applyTheme();
    });

    // Overview quick actions
    document.getElementById('btnQuickPractice').addEventListener('click', () => {
      ui.mcqMode = 'practice';
      ui.mcqStatusFilter = 'unanswered';
      document.getElementById('mcqStatusFilter').value = 'unanswered';
      ui.mcqFocusIdx = 0;
      switchTab('mcq');
    });

    document.getElementById('btnQuickExam').addEventListener('click', () => {
      ui.mcqMode = 'exam';
      ui.examPhase = 'setup';
      ui.examChapters = [1, 2, 3, 4, 5, 6];
      ui.examCount = 30;
      ui.examMinutes = 20;
      switchTab('mcq');
    });

    document.getElementById('btnQuickShort').addEventListener('click', () => {
      ui.shortMode = 'flashcard';
      switchTab('short');
    });

    document.getElementById('kpiWrongCard').addEventListener('click', () => {
      ui.mcqMode = 'practice';
      ui.mcqChapter = 'all';
      ui.mcqStatusFilter = 'wrong';
      ui.mcqFocusIdx = 0;
      document.getElementById('mcqChapterFilter').value = 'all';
      document.getElementById('mcqStatusFilter').value = 'wrong';
      switchTab('mcq');
    });

    document.getElementById('kpiShortCard').addEventListener('click', () => switchTab('short'));
    document.getElementById('kpiEssayCard').addEventListener('click', () => switchTab('essay'));

    document.getElementById('btnResetProgress').addEventListener('click', () => {
      if (confirm('Xóa toàn bộ tiến độ ôn tập, câu đã thuộc và bản nháp tự luận?')) {
        const keepTheme = state.theme;
        localStorage.removeItem(STORAGE_KEY);
        state = loadState();
        state.theme = keepTheme;
        saveState();
        renderCurrentTab();
      }
    });

    // MCQ Controls
    document.getElementById('mcqModePracticeBtn').addEventListener('click', () => {
      ui.mcqMode = 'practice';
      renderMcq();
    });
    document.getElementById('mcqModeExamBtn').addEventListener('click', () => {
      ui.mcqMode = 'exam';
      renderMcq();
    });
    document.getElementById('mcqChapterFilter').addEventListener('change', (e) => {
      ui.mcqChapter = e.target.value;
      ui.mcqFocusIdx = 0;
      renderMcqPractice();
    });
    document.getElementById('mcqStatusFilter').addEventListener('change', (e) => {
      ui.mcqStatusFilter = e.target.value;
      ui.mcqFocusIdx = 0;
      renderMcqPractice();
    });
    document.getElementById('mcqSearchInput').addEventListener('input', (e) => {
      ui.mcqSearch = e.target.value;
      ui.mcqFocusIdx = 0;
      renderMcqPractice();
    });
    document.getElementById('toggleSingleView').addEventListener('change', (e) => {
      ui.mcqSingleView = e.target.checked;
      renderMcqPractice();
    });
    document.getElementById('toggleShuffleOptions').addEventListener('change', (e) => {
      ui.mcqShuffleOptions = e.target.checked;
      shuffledOptionCache.clear();
      renderMcqPractice();
    });
    document.getElementById('toggleShowAnswerKey').addEventListener('change', (e) => {
      ui.mcqShowAnswerKey = e.target.checked;
      renderMcqPractice();
    });
    document.getElementById('btnShuffleMcqOrder').addEventListener('click', () => {
      ui.mcqOrderIds = shuffleArray(ALL_MCQS.map((q) => q.id));
      ui.mcqFocusIdx = 0;
      renderMcqPractice();
    });
    document.getElementById('btnResetMcqOrder').addEventListener('click', () => {
      ui.mcqOrderIds = ALL_MCQS.map((q) => q.id);
      ui.mcqFocusIdx = 0;
      renderMcqPractice();
    });

    // Short Answers Controls
    document.querySelectorAll('[data-short-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.shortMode = btn.dataset.shortMode;
        renderShort();
      });
    });
    document.getElementById('shortStatusFilter').addEventListener('change', (e) => {
      ui.shortStatusFilter = e.target.value;
      ui.shortFocusIdx = 0;
      ui.shortFlipped = false;
      renderShort();
    });
    document.getElementById('shortSearchInput').addEventListener('input', (e) => {
      ui.shortSearch = e.target.value;
      ui.shortFocusIdx = 0;
      renderShort();
    });
    document.getElementById('btnShuffleShort').addEventListener('click', () => {
      ui.shortOrderIds = shuffleArray(DATA.shortAnswers.map((s) => s.id));
      ui.shortFocusIdx = 0;
      ui.shortFlipped = false;
      renderShort();
    });

    // Essay Controls
    document.querySelectorAll('[data-essay-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.essayMode = btn.dataset.essayMode;
        renderEssay();
      });
    });

    // Global Search Controls
    document.getElementById('globalSearchInput').addEventListener('input', (e) => {
      ui.globalQuery = e.target.value;
      renderGlobalSearch();
    });
    document.querySelectorAll('[data-search-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.globalType = btn.dataset.searchType;
        renderGlobalSearch();
      });
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.key === '/' && !typing) {
        e.preventDefault();
        switchTab('search');
        document.getElementById('globalSearchInput')?.focus();
        return;
      }

      if (typing) return;

      if (ui.activeTab === 'mcq' && ui.mcqMode === 'practice' && ui.mcqSingleView) {
        const filtered = getFilteredMcqs();
        if (!filtered.length) return;
        const current = filtered[ui.mcqFocusIdx];
        if (e.key === 'ArrowRight') {
          if (ui.mcqFocusIdx < filtered.length - 1) {
            ui.mcqFocusIdx++;
            renderMcqPractice();
          }
        } else if (e.key === 'ArrowLeft') {
          if (ui.mcqFocusIdx > 0) {
            ui.mcqFocusIdx--;
            renderMcqPractice();
          }
        } else if (['1', '2', '3', '4', 'a', 'b', 'c', 'd', 'A', 'B', 'C', 'D'].includes(e.key)) {
          const mapIdx = { '1': 0, '2': 1, '3': 2, '4': 3, a: 0, b: 1, c: 2, d: 3 }[e.key.toLowerCase()];
          const opts = getDisplayOptions(current, ui.mcqShuffleOptions);
          if (opts[mapIdx]) handleMcqPick(current.id, opts[mapIdx].label);
        }
      } else if (ui.activeTab === 'short' && ui.shortMode === 'flashcard') {
        const items = getFilteredShorts();
        if (!items.length) return;
        if (e.key === ' ') {
          e.preventDefault();
          ui.shortFlipped = !ui.shortFlipped;
          renderShort();
        } else if (e.key === 'ArrowRight' && ui.shortFocusIdx < items.length - 1) {
          ui.shortFocusIdx++;
          ui.shortFlipped = false;
          ui.shortUserDraft = '';
          renderShort();
        } else if (e.key === 'ArrowLeft' && ui.shortFocusIdx > 0) {
          ui.shortFocusIdx--;
          ui.shortFlipped = false;
          ui.shortUserDraft = '';
          renderShort();
        }
      }
    });
  }

  // --- Init ---
  applyTheme();
  initEventListeners();
  renderCurrentTab();
})();
