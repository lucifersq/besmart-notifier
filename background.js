// BeSmart Deadline Notifier - Background Service Worker v5
// v3.0: Badge count, improved tab selection, Moodle 5.2 compatible

const ALARM_CHECK = 'besmart-check';
const CHECK_INTERVAL_HOURS = 4;
const BESMART_URL = 'https://besmart.uny.ac.id/v2';

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM_CHECK, { periodInMinutes: CHECK_INTERVAL_HOURS * 60 });
  updateBadge();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_CHECK) triggerScrape();
});

chrome.runtime.onStartup.addListener(() => {
  triggerScrape();
  updateBadge();
});

// ---- Badge count ----
async function updateBadge() {
  const result = await chrome.storage.local.get(['assignments', 'dismissed']);
  const assignments = result.assignments || [];
  const dismissed = result.dismissed || {};

  const active = assignments.filter(a => {
    if (dismissed[a.id] || a.submissionStatus === 'submitted') return false;
    if (!a.deadline) return true; // tanpa deadline tetap dihitung
    return new Date(a.deadline) > new Date(); // belum overdue
  });

  const count = active.length;
  if (count > 0) {
    chrome.action.setBadgeText({ text: String(count) });
    chrome.action.setBadgeBackgroundColor({ color: '#4f6ef7' });
  } else {
    chrome.action.setBadgeText({ text: '' });
  }
}

// ---- Trigger scrape on an appropriate tab ----
async function triggerScrape() {
  const tabs = await chrome.tabs.query({ url: 'https://besmart.uny.ac.id/*' });

  // Prefer dashboard/overview/course pages over individual assignment pages
  const priorityOrder = t => {
    if (t.url.includes('/my/courses') || t.url.includes('/my/')) return 0;
    if (t.url.includes('/course/view')) return 1;
    if (t.url.endsWith('/v2/') || t.url.endsWith('/v2')) return 2;
    if (!t.url.includes('/mod/')) return 3;
    return 4;
  };

  tabs.sort((a, b) => priorityOrder(a) - priorityOrder(b));
  const goodTab = tabs[0];

  if (goodTab) {
    chrome.tabs.sendMessage(goodTab.id, { action: 'scrape' }).catch(() => {
      chrome.scripting.executeScript({ target: { tabId: goodTab.id }, files: ['content.js'] });
    });
  }
}

// ---- Message handling ----
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'assignments') {
    processAssignments(message.data, message.stats).then(() => {
      chrome.runtime.sendMessage({
        action: 'assignments',
        data: message.data,
        stats: message.stats
      }).catch(() => {});
    });
    sendResponse({ ok: true });
  }
  if (message.action === 'progress') {
    chrome.runtime.sendMessage({ action: 'progress', text: message.text }).catch(() => {});
    sendResponse({ ok: true });
  }
  if (message.action === 'manualCheck') {
    triggerScrape();
    sendResponse({ ok: true });
  }
  if (message.action === 'updateBadge') {
    updateBadge();
    sendResponse({ ok: true });
  }
});

// ---- Assignment processing & notifications ----
const PAST_LIMIT_DAYS = 90;

async function processAssignments(assignments, stats) {
  if (!assignments || assignments.length === 0) {
    await updateBadge();
    return;
  }

  const stored = await chrome.storage.local.get(['assignments', 'notified', 'dismissed']);
  const oldAssignments = stored.assignments || [];
  const notified = stored.notified || {};
  const dismissed = stored.dismissed || {};
  const now = Date.now();

  const cutoff = now - PAST_LIMIT_DAYS * 24 * 60 * 60 * 1000;
  const filtered = assignments.filter(a => {
    if (!a.deadline) return true;
    const d = new Date(a.deadline).getTime();
    if (isNaN(d)) return true;
    if (d < cutoff && a.submissionStatus !== 'submitted') {
      return true;
    }
    return d >= cutoff;
  });

  for (const a of filtered) {
    if (dismissed[a.id]) continue;

    const deadline = a.deadline ? new Date(a.deadline).getTime() : null;
    if (!deadline || isNaN(deadline)) continue;

    const msLeft = deadline - now;
    const daysLeft = msLeft / (1000 * 60 * 60 * 24);

    const keyNew = a.id + '_new';
    const keyH3 = a.id + '_h3';
    const keyH1 = a.id + '_h1';
    const keyOverdue = a.id + '_overdue';

    const isNew = !oldAssignments.find(old => old.id === a.id);
    if (isNew && !notified[keyNew]) {
      if (daysLeft > 0) {
        sendNotif(`\U0001F4DA Tugas Baru: ${a.course}`, `${a.title}\nDeadline: ${formatDate(a.deadline)}`, a.url);
      }
      notified[keyNew] = now;
    }

    if (!notified[keyOverdue] && daysLeft <= 0 && a.submissionStatus !== 'submitted') {
      const daysLate = Math.ceil(Math.abs(daysLeft));
      sendNotif(
        `\u26A0\uFE0F Terlambat ${daysLate} hari: ${a.course}`,
        `${a.title}\nDeadline: ${formatDate(a.deadline)} \u2014 belum dikumpul!`,
        a.url
      );
      notified[keyOverdue] = now;
    }

    if (daysLeft > 0 && daysLeft <= 3.5 && !notified[keyH3]) {
      sendNotif(`\u26A0\uFE0F H-3 Deadline: ${a.course}`, `${a.title}\nDeadline: ${formatDate(a.deadline)}`, a.url);
      notified[keyH3] = now;
    }

    if (daysLeft > 0 && daysLeft <= 1.5 && !notified[keyH1]) {
      sendNotif(`\U0001F6A8 BESOK DEADLINE: ${a.course}`, `${a.title}\nDeadline: ${formatDate(a.deadline)} \u2014 segera kumpul!`, a.url);
      notified[keyH1] = now;
    }
  }

  // Cleanup notified keys > 30 hari
  for (const key in notified) {
    if (now - notified[key] > 30 * 24 * 60 * 60 * 1000) delete notified[key];
  }

  // Cleanup dismissed items > 90 hari
  const dismissedCutoff = now - PAST_LIMIT_DAYS * 24 * 60 * 60 * 1000;
  const dismissedIdsToClean = [];
  for (const id in dismissed) {
    if (dismissed[id] < dismissedCutoff) {
      dismissedIdsToClean.push(id);
      delete dismissed[id];
    }
  }

  if (dismissedIdsToClean.length > 0) {
    const cleanSet = new Set(dismissedIdsToClean);
    const finalFiltered = filtered.filter(a => {
      if (!cleanSet.has(a.id)) return true;
      if (a.deadline) {
        const d = new Date(a.deadline).getTime();
        if (!isNaN(d) && d < dismissedCutoff && a.submissionStatus !== 'submitted') {
          return true;
        }
      }
      return false;
    });

    await chrome.storage.local.set({
      assignments: finalFiltered,
      notified,
      dismissed,
      lastCheck: now,
      lastStats: stats || null
    });
  } else {
    await chrome.storage.local.set({
      assignments: filtered,
      notified,
      dismissed,
      lastCheck: now,
      lastStats: stats || null
    });
  }

  // Update badge after processing
  await updateBadge();
}

function sendNotif(title, message, url) {
  const id = 'bs_' + Date.now();
  chrome.notifications.create(id, {
    type: 'basic', iconUrl: 'icons/icon128.png',
    title, message, priority: 2
  });
  chrome.storage.local.get(['notifUrls'], r => {
    const urls = r.notifUrls || {};
    urls[id] = url;
    chrome.storage.local.set({ notifUrls: urls });
  });
}

chrome.notifications.onClicked.addListener((id) => {
  chrome.storage.local.get(['notifUrls'], r => {
    const url = (r.notifUrls || {})[id];
    if (url) chrome.tabs.create({ url });
    chrome.notifications.clear(id);
  });
});

function formatDate(dateStr) {
  return new Date(dateStr).toLocaleDateString('id-ID', {
    weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit'
  });
}
