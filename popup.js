// BeSmart Notifier - Popup Script v6
// v3.0: Improved UI, version info, debug mode, better error handling

const BESMART_URL = 'https://besmart.uny.ac.id/v2';
const AUTO_REFRESH_INTERVAL = 30 * 60 * 1000;

let isScanning = false;

// ---- Navigasi ----
document.getElementById('openBesmart').addEventListener('click', () => {
  chrome.tabs.create({ url: BESMART_URL + '/my/' });
  window.close();
});

// ---- Cek Sekarang ----
document.getElementById('syncBtn').addEventListener('click', () => {
  startScan(false);
});

// ---- Core: Start scan dengan instant cache display ----
function startScan(isAuto) {
  if (isScanning) return;
  isScanning = true;

  const btn = document.getElementById('syncBtn');
  const dot = document.getElementById('statusDot');
  btn.disabled = true;
  dot.classList.add('scanning');

  loadAssignments(isAuto);
  updateScanUI(btn, 'Memulai scan...');

  chrome.tabs.query({ url: 'https://besmart.uny.ac.id/*' }, (tabs) => {
    if (tabs.length > 0) {
      const tabId = tabs[0].id;
      const startTime = Date.now();

      function onProgress(message) {
        if (message.action === 'progress' && message.text) {
          const elapsed = Math.round((Date.now() - startTime) / 1000);
          updateScanUI(btn, message.text, elapsed);
        }
      }

      function onDone(message) {
        if (message.action === 'assignments') {
          chrome.runtime.onMessage.removeListener(onDone);
          chrome.runtime.onMessage.removeListener(onProgress);
          clearTimeout(fallback);

          const elapsed = Math.round((Date.now() - startTime) / 1000);
          isScanning = false;
          btn.disabled = false;
          btn.textContent = 'Cek Sekarang';
          dot.classList.remove('scanning');

          loadAssignments(false);
          flashUpdated(elapsed);
        }
      }

      chrome.runtime.onMessage.addListener(onProgress);
      chrome.runtime.onMessage.addListener(onDone);

      const fallback = setTimeout(() => {
        chrome.runtime.onMessage.removeListener(onDone);
        chrome.runtime.onMessage.removeListener(onProgress);
        isScanning = false;
        btn.disabled = false;
        btn.textContent = 'Cek Sekarang';
        loadAssignments(false);
      }, 120000); // 2 min timeout (increased for Moodle 5.x)

      chrome.tabs.sendMessage(tabId, { action: 'scrape' }, (resp) => {
        if (chrome.runtime.lastError) {
          chrome.scripting.executeScript(
            { target: { tabId }, files: ['content.js'] }
          );
        }
      });

    } else {
      isScanning = false;
      btn.disabled = false;
      btn.textContent = 'Cek Sekarang';
      dot.classList.remove('scanning');
      showLoginPrompt();
    }
  });
}

function updateScanUI(btn, text, secs) {
  const secText = secs !== undefined ? ` (${secs}s)` : '';
  btn.textContent = text + secText;
}

function flashUpdated(elapsedSecs) {
  const lastCheck = document.getElementById('lastCheck');
  lastCheck.textContent = `Baru saja di-update (${elapsedSecs}s)`;
  lastCheck.classList.add('flash-green');
  setTimeout(() => {
    lastCheck.classList.remove('flash-green');
    loadStatusText();
  }, 3000);
  const dotEl = document.getElementById('statusDot');
  if (dotEl) dotEl.classList.remove('scanning');
}

function loadStatusText() {
  chrome.storage.local.get(['lastCheck', 'lastStats'], (r) => {
    const lastCheck = r.lastCheck;
    const lastStats = r.lastStats;
    const el = document.getElementById('lastCheck');
    if (lastCheck) {
      let text = 'Terakhir cek: ' + new Date(lastCheck).toLocaleTimeString('id-ID', {
        hour: '2-digit', minute: '2-digit'
      });
      if (lastStats && lastStats.cacheHits > 0) {
        text += ` (${lastStats.cacheHits} cache, ${lastStats.freshFetches} fresh)`;
      }
      el.textContent = text;
    }
  });
}

function checkAutoRefresh() {
  chrome.storage.local.get(['lastCheck'], (r) => {
    const lastCheck = r.lastCheck || 0;
    const age = Date.now() - lastCheck;
    if (age > AUTO_REFRESH_INTERVAL && lastCheck > 0) {
      startScan(true);
    } else if (lastCheck === 0) {
      showLoginPrompt();
    }
  });
}

// ---- Event delegation ----
document.getElementById('content').addEventListener('click', (e) => {
  if (e.target.id === 'btnLogin') {
    chrome.tabs.create({ url: BESMART_URL + '/my/' });
    window.close();
    return;
  }

  const btnOpen = e.target.closest('.btn-open');
  if (btnOpen) {
    const url = btnOpen.dataset.url;
    if (url) { chrome.tabs.create({ url }); window.close(); }
    return;
  }

  const btnDone = e.target.closest('.btn-done, .btn-undone');
  if (btnDone) {
    const id = btnDone.dataset.id;
    toggleDismissed(id);
    return;
  }

  const card = e.target.closest('.card[data-url]');
  if (card && !e.target.closest('.card-actions')) {
    chrome.tabs.create({ url: card.dataset.url });
    window.close();
  }
});

function toggleDismissed(id) {
  chrome.storage.local.get(['dismissed'], (r) => {
    const dismissed = r.dismissed || {};
    if (dismissed[id]) {
      delete dismissed[id];
    } else {
      dismissed[id] = Date.now();
    }
    chrome.storage.local.set({ dismissed }, () => {
      loadAssignments(false);
      chrome.runtime.sendMessage({ action: 'updateBadge' }).catch(() => {});
    });
  });
}

// ---- Helpers ----
function getDaysLeft(deadlineStr) {
  if (!deadlineStr) return null;
  return (new Date(deadlineStr) - Date.now()) / (1000 * 60 * 60 * 24);
}

function formatDeadline(dateStr) {
  if (!dateStr) return 'Tidak ada deadline';
  return new Date(dateStr).toLocaleDateString('id-ID', {
    weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit'
  });
}

function getUrgency(daysLeft, isDone) {
  if (isDone) return { level: 'done', label: 'Selesai' };
  if (daysLeft === null) return { level: 'normal', label: 'Tugas' };
  if (daysLeft < 0) {
    const daysLate = Math.ceil(Math.abs(daysLeft));
    return { level: 'overdue', label: daysLate + ' hari terlambat' };
  }
  if (daysLeft <= 1.5) return { level: 'h1', label: 'Besok!' };
  if (daysLeft <= 3.5) return { level: 'h3', label: 'H-3' };
  return { level: 'normal', label: Math.ceil(daysLeft) + ' hari lagi' };
}

function escHtml(str) {
  return (str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function makeCard(a, isDone) {
  const days = getDaysLeft(a.deadline);
  const { level, label } = getUrgency(days, isDone);
  const doneClass = isDone ? ' dismissed' : '';
  const isAutoSubmitted = a.submissionStatus === 'submitted';

  let doneBtn = '';
  if (isAutoSubmitted) {
    doneBtn = '<span class="badge done badge-submitted">Dikumpul</span>';
  } else if (isDone) {
    doneBtn = '<button class="btn-action btn-undone" data-id="' + escHtml(a.id) + '">Aktifkan</button>';
  } else {
    doneBtn = '<button class="btn-action btn-done" data-id="' + escHtml(a.id) + '">Selesai</button>';
  }

  return '<div class="card ' + level + doneClass + '" data-url="' + escHtml(a.url) + '">' +
    '<div class="card-top">' +
      '<div class="card-title">' + escHtml(a.title) + '</div>' +
      '<span class="badge ' + level + '">' + label + '</span>' +
    '</div>' +
    '<div class="card-course">' + escHtml(a.course) + '</div>' +
    (a.deadline ? '<div class="card-deadline">' + formatDeadline(a.deadline) + '</div>' : '') +
    '<div class="card-actions">' +
      doneBtn +
      '<button class="btn-action btn-open" data-url="' + escHtml(a.url) + '">Buka</button>' +
    '</div>' +
  '</div>';
}

function showLoginPrompt() {
  document.getElementById('content').innerHTML =
    '<div class="not-logged">' +
      '<p>BeSmart belum terbuka atau belum login.<br>' +
      'Buka BeSmart dulu, login, lalu klik "Cek Sekarang".</p>' +
    '</div>' +
    '<button class="open-besmart" id="btnLogin">Login ke BeSmart</button>';
}

function loadAssignments(isAuto) {
  chrome.storage.local.get(['assignments', 'lastCheck', 'dismissed', 'lastStats'], (result) => {
    const assignments = result.assignments || [];
    const dismissed = result.dismissed || {};
    const lastCheck = result.lastCheck;

    if (lastCheck && !isScanning) {
      loadStatusText();
    }

    const content = document.getElementById('content');

    if (assignments.length === 0) {
      if (!isAuto) showLoginPrompt();
      return;
    }

    const active = assignments.filter(a => !dismissed[a.id] && a.submissionStatus !== 'submitted');
    const done = assignments.filter(a => dismissed[a.id] || a.submissionStatus === 'submitted');

    const withDate = active.filter(a => a.deadline);
    const noDate = active.filter(a => !a.deadline);

    const upcoming = withDate
      .filter(a => getDaysLeft(a.deadline) > 0)
      .sort((a, b) => new Date(a.deadline) - new Date(b.deadline));

    const past = withDate
      .filter(a => getDaysLeft(a.deadline) <= 0)
      .sort((a, b) => new Date(b.deadline) - new Date(a.deadline));

    let html = '';

    if (isScanning) {
      html += '<div class="updating-bar"><span class="spin">&#x21BB;</span> Memperbarui data...</div>';
    }

    if (past.length > 0) {
      html += '<div class="section-label danger">TERLAMBAT (' + past.length + ')</div>';
      past.forEach(a => { html += makeCard(a, false); });
    }

    const urgent = upcoming.filter(a => getDaysLeft(a.deadline) <= 1.5);
    const soon = upcoming.filter(a => getDaysLeft(a.deadline) > 1.5);

    if (urgent.length > 0) {
      html += '<div class="section-label mt urgent-label">BESOK DEADLINE (' + urgent.length + ')</div>';
      urgent.forEach(a => { html += makeCard(a, false); });
    }

    if (soon.length > 0) {
      html += '<div class="section-label mt">AKTIF (' + soon.length + ')</div>';
      soon.forEach(a => { html += makeCard(a, false); });
    }

    if (noDate.length > 0) {
      html += '<div class="section-label mt">TANPA DEADLINE (' + noDate.length + ')</div>';
      noDate.forEach(a => { html += makeCard(a, false); });
    }

    if (done.length > 0) {
      html += '<div class="section-label mt">SELESAI (' + done.length + ')</div>';
      done.forEach(a => { html += makeCard(a, true); });
    }

    if (past.length === 0 && upcoming.length === 0 && noDate.length === 0 && done.length === 0) {
      html = '<div class="empty"><div class="empty-icon">&#x2705;</div>' +
        '<div class="empty-text">Semua tugas sudah selesai!</div></div>';
    }

    content.innerHTML = html;
  });
}

// ---- Init ----
loadAssignments(true);
checkAutoRefresh();
