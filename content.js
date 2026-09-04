// BeSmart Deadline Notifier - Content Script v6
// Moodle 5.2 compatible — robust selectors, multi-strategy course discovery
// Supports both Moodle 4.x (Moove) and Moodle 5.x (Moove refreshed)

(function () {
  'use strict';

  const SKIP_TYPES = [
    'kalender', 'calendar', 'forum', 'komentar', 'comment',
    'chat', 'wiki', 'glossary', 'survey', 'choice', 'feedback',
    'label', 'page', 'resource', 'url', 'book', 'imscp', 'lesson',
    'show comment', 'show comments', 'attendance', 'quiz', 'workshop'
  ];

  const MONTHS = {
    january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
    july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
    januari: 0, februari: 1, maret: 2, mei: 4, juni: 5,
    juli: 6, agustus: 7, oktober: 9, desember: 11
  };

  const BASE = 'https://besmart.uny.ac.id/v2';
  const CONCURRENCY = 6;
  const FETCH_TIMEOUT = 15000;
  const COURSE_CACHE_TTL = 30 * 60 * 1000;
  const COURSE_STALE_TTL = 2 * 60 * 60 * 1000;

  // ---- Helpers ----

  function shouldSkip(title) {
    if (!title) return true;
    const low = title.toLowerCase();
    return SKIP_TYPES.some(t => low.includes(t));
  }

  async function fetchDoc(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
    try {
      const resp = await fetch(url, { credentials: 'include', signal: controller.signal });
      clearTimeout(timer);
      if (!resp.ok) return null;
      const html = await resp.text();
      return new DOMParser().parseFromString(html, 'text/html');
    } catch (e) {
      clearTimeout(timer);
      return null;
    }
  }

  async function fetchAll(urls, concurrency = CONCURRENCY) {
    const results = [];
    for (let i = 0; i < urls.length; i += concurrency) {
      const batch = urls.slice(i, i + concurrency);
      const batchResults = await Promise.all(batch.map(url => fetchDoc(url)));
      results.push(...batchResults);
    }
    return results;
  }

  function parseMoodleDate(str) {
    if (!str || str.trim() === '-') return null;
    const lower = str.toLowerCase().trim();

    // Try Indonesian/English month names
    for (const [name, idx] of Object.entries(MONTHS)) {
      if (lower.includes(name)) {
        const m = str.match(/(\d{1,2})\s+\w+\s+(\d{4})(?:,?\s*(\d{1,2}):(\d{2}))?/i);
        if (m) {
          const d = new Date(parseInt(m[2]), idx, parseInt(m[1]),
            m[3] ? parseInt(m[3]) : 23, m[4] ? parseInt(m[4]) : 59);
          return isNaN(d.getTime()) ? null : d.toISOString();
        }
      }
    }

    // Try ISO-like formats: "2026-09-15 23:59" or "15 September 2026"
    const isoMatch = str.match(/(\d{4})-(\d{2})-(\d{2})[\sT](\d{1,2}):(\d{2})/);
    if (isoMatch) {
      const d = new Date(parseInt(isoMatch[1]), parseInt(isoMatch[2]) - 1, parseInt(isoMatch[3]),
        parseInt(isoMatch[4]), parseInt(isoMatch[5]));
      return isNaN(d.getTime()) ? null : d.toISOString();
    }

    const d = new Date(str);
    return isNaN(d.getTime()) ? null : d.toISOString();
  }

  function parseSubmissionStatus(text) {
    const v = (text || '').toLowerCase().trim();
    if (v.includes('submitted') || v.includes('dikirim')) return 'submitted';
    if (v.includes('graded') || v.includes('dinilai')) return 'submitted';
    if (v.includes('draft')) return 'draft';
    if (v.includes('no attempt') || v.includes('belum') || v.includes('nothing')) return 'none';
    return 'unknown';
  }

  function sendProgress(text) {
    try {
      chrome.runtime.sendMessage({ action: 'progress', text });
    } catch (e) { }
  }

  function getCourseCache() {
    return new Promise(resolve => {
      chrome.storage.local.get(['courseCache'], r => resolve(r.courseCache || {}));
    });
  }

  function setCourseCache(cache) {
    return new Promise(resolve => {
      chrome.storage.local.set({ courseCache: cache }, resolve);
    });
  }

  function isCourseStale(cachedAssignments) {
    if (!cachedAssignments || cachedAssignments.length === 0) return false;
    const now = Date.now();
    return cachedAssignments.every(a => {
      if (a.submissionStatus !== 'submitted') return false;
      if (!a.deadline) return false;
      return (now - new Date(a.deadline).getTime()) > 14 * 24 * 60 * 60 * 1000;
    });
  }

  // ============================================================
  // LOGIN DETECTION — Moodle 4.x + 5.x compatible
  // ============================================================

  function detectLogin() {
    // Strategy 1: Classic Moodle user menu (4.x and some 5.x)
    if (document.querySelector('.usermenu, #user-menu, [data-region="user-menu"]')) return true;
    // Strategy 2: Moove theme specific
    if (document.querySelector('.userbutton, .moove-user-menu')) return true;
    // Strategy 3: Moodle 5.x user navigation area
    const userNav = document.querySelector('#usernavigation');
    if (userNav) {
      // Check if it contains actual user links (not just login)
      const hasUserLinks = userNav.querySelector('.dropdown-menu a[href*="/user/"]') ||
        userNav.querySelector('.action-menu a[href*="/user/"]');
      if (hasUserLinks) return true;
      // If usernavigation exists and has more than just language/login, user is logged in
      const links = userNav.querySelectorAll('a, button');
      if (links.length > 2) return true;
    }
    // Strategy 4: Check for profile/edit links anywhere
    if (document.querySelector('a[href*="/user/edit.php"], a[href*="/user/profile.php"]')) return true;
    // Strategy 5: Check page body for logged-in class (Moodle 5.x)
    if (document.body.classList.contains('loggedin') || document.body.dataset.userId) return true;
    // Strategy 6: Moodle config
    if (typeof M !== 'undefined' && M.cfg && M.cfg.userId && M.cfg.userId > 0) return true;
    // Strategy 7: Check for avatar/img in user nav
    const userImg = document.querySelector('#usernavigation img[src*="pluginfile.php/user/"]');
    if (userImg) return true;
    return false;
  }

  // ============================================================
  // COURSE ID EXTRACTION — Multi-strategy for Moodle 5.x
  // ============================================================

  function getCourseIds() {
    const ids = new Set();

    // Strategy 1: Links to course/view.php (universal Moodle)
    document.querySelectorAll('a[href*="/course/view.php"]').forEach(a => {
      const m = a.href.match(/course\/view\.php\?id=(\d+)/);
      if (m) ids.add(m[1]);
    });

    // Strategy 2: data-courseid attribute (Moodle 4.x)
    document.querySelectorAll('[data-courseid]').forEach(el => {
      const id = el.dataset.courseid;
      if (id) ids.add(String(id));
    });

    // Strategy 3: Moodle 5.x course cards — data attributes
    document.querySelectorAll('[data-course-id], [data-courseid]').forEach(el => {
      const id = el.dataset.courseId || el.dataset.courseid;
      if (id) ids.add(String(id));
    });

    // Strategy 4: Course overview block (Moodle 5.x default on dashboard)
    // The course overview block uses links with course IDs
    document.querySelectorAll('.block_courselist .course-link, .block_course_overview .course-link, '
      + '.courseoverview .coursename a, .dashboard-card .card-link, '
      + '[class*="course"] a[href*="course/view.php"]').forEach(a => {
      const m = a.href.match(/course\/view\.php\?id=(\d+)/);
      if (m) ids.add(m[1]);
    });

    // Strategy 5: Moodle 5.x Dashboard course list
    document.querySelectorAll('.dashboard-card-deck a[href*="/course/view.php"], '
      + '.course-list-item a[href*="/course/view.php"], '
      + '.course-card a[href*="/course/view.php"]').forEach(a => {
      const m = a.href.match(/course\/view\.php\?id=(\d+)/);
      if (m) ids.add(m[1]);
    });

    // Strategy 6: Dropdowns / selects with course options
    document.querySelectorAll('select option[value*="course"], .mycourses a[href*="course"], '
      + '.dropdown-menu a[href*="/course/"]').forEach(el => {
      const href = el.href || el.value;
      const m = (href || '').match(/course\/view\.php\?id=(\d+)/);
      if (m) ids.add(m[1]);
    });

    // Strategy 7: Moodle 5.x favorites / starred courses
    document.querySelectorAll('.favourite-course a[href*="/course/view.php"], '
      + '.starred-course a[href*="/course/view.php"]').forEach(a => {
      const m = a.href.match(/course\/view\.php\?id=(\d+)/);
      if (m) ids.add(m[1]);
    });

    // Strategy 8: Search for course IDs in any element with course-related data
    document.querySelectorAll('[class*="course"][data-id]').forEach(el => {
      const id = el.dataset.id;
      if (id && /^\d+$/.test(id) && parseInt(id) > 1) ids.add(id);
    });

    // Strategy 9: Parse course URLs from page content via text search
    const bodyText = document.body.innerHTML;
    const courseUrlRegex = /course\/view\.php\?id=(\d+)/g;
    let match;
    while ((match = courseUrlRegex.exec(bodyText)) !== null) {
      if (parseInt(match[1]) > 1) ids.add(match[1]);
    }

    console.log('[BeSmart v3] Course IDs found:', [...ids]);
    return [...ids];
  }

  // ============================================================
  // ASSIGNMENT INDEX PAGE PARSER — Moodle 4.x + 5.x
  // ============================================================

  function parseAssignIndexPage(doc, courseId) {
    const assignments = [];

    // --- Try table-based parsing first (Moodle core) ---
    const tables = doc.querySelectorAll('table');
    let targetTable = null;

    for (const table of tables) {
      const headers = table.querySelectorAll('thead th');
      const headerTexts = [...headers].map(th => th.textContent.toLowerCase().trim());
      if (headerTexts.some(h => h.includes('due') || h.includes('date') || h.includes('waktu'))) {
        targetTable = table;
        break;
      }
    }

    if (!targetTable) {
      for (const table of tables) {
        if (table.querySelector('a[href*="/mod/assign/view.php"]')) {
          targetTable = table;
          break;
        }
      }
    }

    if (targetTable) {
      const headers = targetTable.querySelectorAll('thead th, thead td');
      const headerMap = {};
      [...headers].forEach((th, idx) => {
        const t = th.textContent.toLowerCase().trim();
        if (t.includes('assignment') || t.includes('tugas') || t.includes('name') || t.includes('nama')) {
          headerMap.name = idx;
        }
        if (t.includes('due') || t.includes('date') || t.includes('batas') || t.includes('waktu')) {
          headerMap.due = idx;
        }
        if (t.includes('submission') || t.includes('status') || t.includes('kumpul')) {
          headerMap.status = idx;
        }
        if (t.includes('grade') || t.includes('nilai')) {
          headerMap.grade = idx;
        }
      });

      const rows = targetTable.querySelectorAll('tbody tr, tr[class*="r"]');
      for (const row of rows) {
        const cells = row.querySelectorAll('td');
        if (cells.length < 2) continue;

        const nameCell = headerMap.name !== undefined ? cells[headerMap.name] : cells[0];
        const link = nameCell.querySelector('a[href*="/mod/assign/view.php"]');
        if (!link) continue;

        const idMatch = link.href.match(/[?&]id=(\d+)/);
        if (!idMatch) continue;

        const title = link.textContent.trim();
        if (!title || shouldSkip(title)) continue;

        const dueCell = headerMap.due !== undefined ? cells[headerMap.due] : null;
        const dueText = dueCell ? dueCell.textContent.trim() : '';
        const deadline = parseMoodleDate(dueText);

        const statusCell = headerMap.status !== undefined ? cells[headerMap.status] : null;
        const submissionStatus = parseSubmissionStatus(statusCell ? statusCell.textContent : '');

        const gradeCell = headerMap.grade !== undefined ? cells[headerMap.grade] : null;
        const gradeText = gradeCell ? gradeCell.textContent.trim() : '';
        const isGraded = gradeText && gradeText !== '-' && gradeText !== '' && !gradeText.toLowerCase().includes('no');

        let courseName = doc.querySelector('.page-header-headings h1, h1')?.textContent.trim() || null;
        if (courseName) {
          courseName = courseName.replace(/^assignments?\s*[|\u2013\-]\s*/i, '').trim();
        }

        assignments.push({
          id: 'assign_' + idMatch[1],
          url: BASE + '/mod/assign/view.php?id=' + idMatch[1],
          title,
          deadline,
          course: courseName || 'BeSmart',
          submissionStatus: isGraded ? 'submitted' : submissionStatus,
          courseId
        });
      }
    }

    // --- Moodle 5.x: Try activity list / card-based layout ---
    if (assignments.length === 0) {
      // Moodle 5.x might use a different layout for assignment index
      // Check for activity items or cards
      const activityItems = doc.querySelectorAll(
        '.activity-item, .activityinstance, .modtype_assign, '
        + '[data-activityname], .activityname a[href*="/mod/assign/view.php"], '
        + '.cmlist .activity a[href*="/mod/assign/view.php"]'
      );

      for (const item of activityItems) {
        const link = item.tagName === 'A' ? item : item.querySelector('a[href*="/mod/assign/view.php"]');
        if (!link) continue;

        const idMatch = link.href.match(/[?&]id=(\d+)/);
        if (!idMatch) continue;

        const title = link.textContent.trim();
        if (!title || shouldSkip(title)) continue;

        // Try to find deadline near this activity
        let deadline = null;
        const parent = item.closest('.activity-item, .section, .cmlist-item, li, [class*="activity"]');
        if (parent) {
          const dateEl = parent.querySelector('.date, .duedate, [class*="due"], [class*="time"]');
          if (dateEl) deadline = parseMoodleDate(dateEl.textContent.trim());
        }

        let courseName = doc.querySelector('.page-header-headings h1, h1')?.textContent.trim() || null;
        if (courseName) {
          courseName = courseName.replace(/^assignments?\s*[|\u2013\-]\s*/i, '').trim();
        }

        assignments.push({
          id: 'assign_' + idMatch[1],
          url: BASE + '/mod/assign/view.php?id=' + idMatch[1],
          title,
          deadline,
          course: courseName || 'BeSmart',
          submissionStatus: 'unknown',
          courseId
        });
      }
    }

    return assignments;
  }

  // ---- Fallback: Extract assignment links from dashboard ----

  function extractAssignLinksFromPage(doc) {
    const found = new Map();
    doc.querySelectorAll('a[href*="/mod/assign/view.php"]').forEach(link => {
      const m = link.href.match(/[?&]id=(\d+)/);
      if (!m) return;
      const id = m[1];
      if (found.has(id)) return;
      const text = link.textContent.trim();
      if (shouldSkip(text)) return;
      if (['add submission', 'edit submission', 'submit assignment',
        'view all submissions', 'tambah pengiriman', 'ubah pengiriman'].includes(text.toLowerCase())) return;
      found.set(id, { id, url: BASE + '/mod/assign/view.php?id=' + id, linkText: text });
    });
    return [...found.values()];
  }

  // ============================================================
  // MAIN SCRAPE LOGIC
  // ============================================================

  async function scrapeAssignments() {
    const allAssignments = [];
    const seenIds = new Set();
    const now = Date.now();
    let cacheHits = 0;
    let freshFetches = 0;

    // Step 1: Get course IDs
    const courseIds = getCourseIds();
    console.log('[BeSmart v3] Found', courseIds.length, 'courses');
    sendProgress(`Menemukan ${courseIds.length} course...`);

    if (courseIds.length === 0) {
      console.log('[BeSmart v3] No course IDs found. Trying fallback: search assignment links in current page...');
      sendProgress('Tidak ada course, coba fallback...');

      // Ultimate fallback: try to find assignment links directly on the current page
      const dashAssigns = extractAssignLinksFromPage(document);
      if (dashAssigns.length > 0) {
        sendProgress(`Ditemukan ${dashAssigns.length} tugas langsung di halaman...`);
        for (const item of dashAssigns) {
          try {
            const doc = await fetchDoc(item.url);
            if (!doc) continue;

            let deadline = null;
            let submissionStatus = 'unknown';

            // Try table-based extraction
            const rows = doc.querySelectorAll('table tr');
            for (const row of rows) {
              const cells = row.querySelectorAll('td, th');
              if (cells.length < 2) continue;
              const label = cells[0].textContent.toLowerCase().trim();
              const val = cells[1].textContent.trim();
              if (label === 'due date' || label === 'due' || label.includes('batas') || label.includes('waktu berakhir')) {
                deadline = parseMoodleDate(val);
              }
              if (label === 'submission status' || label === 'status pengiriman') {
                submissionStatus = parseSubmissionStatus(val);
              }
            }

            // Moodle 5.x: Try description region for due date
            if (!deadline) {
              doc.querySelectorAll('[class*="field"], .submissionstatus, .assign-summary').forEach(el => {
                const t = el.textContent;
                if (/due\s*(date|:)?.*/i.test(t) && t.length < 120 && !deadline) {
                  const dateText = t.replace(/.*due\s*(date)?[:\s]*/i, '').trim();
                  const parsed = parseMoodleDate(dateText);
                  if (parsed) deadline = parsed;
                }
              });
            }

            // Broader fallback for due date
            if (!deadline) {
              doc.querySelectorAll('p, li, td, span, div, h3, h4').forEach(el => {
                const t = el.childNodes.length <= 3 ? el.textContent.trim() : '';
                if (/^Due:/i.test(t) && t.length < 80 && !deadline) {
                  deadline = parseMoodleDate(t.replace(/^Due:\s*/i, ''));
                }
              });
            }

            const titleEl = doc.querySelector('.page-header-headings h1, h1');
            let courseName = null;
            const crumbs = doc.querySelectorAll('.breadcrumb-item a, nav[aria-label="breadcrumb"] a');
            for (const c of crumbs) {
              const t = c.textContent.trim();
              if (t && t.length > 3 && !['home', 'my courses', 'dashboard', 'beranda', 'moodle'].includes(t.toLowerCase())) {
                courseName = t;
              }
            }

            allAssignments.push({
              id: 'assign_' + item.id,
              url: item.url,
              title: titleEl ? titleEl.textContent.trim() : item.linkText,
              deadline,
              course: courseName || 'BeSmart',
              submissionStatus
            });
          } catch (e) {
            console.warn('[BeSmart v3] Error parsing fallback assignment:', e);
          }
        }
      }

      return {
        assignments: allAssignments,
        stats: { cacheHits: 0, freshFetches: 0, totalCourses: 0 }
      };
    }

    // Step 2: Load cache
    const courseCache = await getCourseCache();

    // Step 3: Determine which courses to fetch fresh
    const toFetch = [];
    const toUseCache = [];

    for (const courseId of courseIds) {
      const cached = courseCache[courseId];
      const age = cached ? now - cached.timestamp : Infinity;

      if (!cached) {
        toFetch.push(courseId);
      } else if (isCourseStale(cached.assignments) && age < COURSE_STALE_TTL) {
        toUseCache.push(courseId);
      } else if (age < COURSE_CACHE_TTL) {
        toUseCache.push(courseId);
      } else {
        toFetch.push(courseId);
      }
    }

    console.log(`[BeSmart v3] Cache: ${toUseCache.length} cached, ${toFetch.length} fresh`);
    sendProgress(`${toUseCache.length} dari cache, ${toFetch.length} di-scan...`);

    // Step 4a: Load from cache
    for (const courseId of toUseCache) {
      const cached = courseCache[courseId];
      if (!cached) continue;
      cacheHits++;
      for (const a of cached.assignments) {
        if (!seenIds.has(a.id)) {
          seenIds.add(a.id);
          allAssignments.push(a);
        }
      }
    }

    // Step 4b: Fetch fresh
    if (toFetch.length > 0) {
      const indexUrls = toFetch.map(id => `${BASE}/mod/assign/index.php?id=${id}`);
      const docs = await fetchAll(indexUrls, CONCURRENCY);
      const newCacheData = {};

      for (let i = 0; i < docs.length; i++) {
        const doc = docs[i];
        const courseId = toFetch[i];
        if (!doc) continue;

        freshFetches++;
        sendProgress(`Scan course ${freshFetches}/${toFetch.length}...`);

        let assignments = parseAssignIndexPage(doc, courseId);

        // If table parsing failed, try individual page fetch for each link found
        if (assignments.length === 0) {
          console.log(`[BeSmart v3] Table parse empty for course ${courseId}, trying fallback...`);
          const links = extractAssignLinksFromPage(doc);
          for (const item of links.slice(0, 10)) { // limit to prevent excessive requests
            try {
              const assignDoc = await fetchDoc(item.url);
              if (!assignDoc) continue;

              let deadline = null;
              let submissionStatus = 'unknown';

              const rows = assignDoc.querySelectorAll('table tr');
              for (const row of rows) {
                const cells = row.querySelectorAll('td, th');
                if (cells.length < 2) continue;
                const label = cells[0].textContent.toLowerCase().trim();
                const val = cells[1].textContent.trim();
                if (label === 'due date' || label === 'due' || label.includes('batas') || label.includes('waktu berakhir')) {
                  deadline = parseMoodleDate(val);
                }
                if (label === 'submission status' || label === 'status pengiriman') {
                  submissionStatus = parseSubmissionStatus(val);
                }
              }

              if (!deadline) {
                assignDoc.querySelectorAll('p, li, td, span, div, h3, h4').forEach(el => {
                  const t = el.childNodes.length <= 3 ? el.textContent.trim() : '';
                  if (/^Due:/i.test(t) && t.length < 80 && !deadline) {
                    deadline = parseMoodleDate(t.replace(/^Due:\s*/i, ''));
                  }
                });
              }

              const titleEl = assignDoc.querySelector('.page-header-headings h1, h1');
              let courseName = null;
              const crumbs = assignDoc.querySelectorAll('.breadcrumb-item a, nav[aria-label="breadcrumb"] a');
              for (const c of crumbs) {
                const t = c.textContent.trim();
                if (t && t.length > 3 && !['home', 'my courses', 'dashboard', 'beranda', 'moodle'].includes(t.toLowerCase())) {
                  courseName = t;
                }
              }

              assignments.push({
                id: 'assign_' + item.id,
                url: item.url,
                title: titleEl ? titleEl.textContent.trim() : item.linkText,
                deadline,
                course: courseName || 'BeSmart',
                submissionStatus,
                courseId
              });
            } catch (e) { }
          }
        }

        for (const a of assignments) {
          if (!seenIds.has(a.id)) {
            seenIds.add(a.id);
            allAssignments.push(a);
          }
        }

        newCacheData[courseId] = {
          assignments,
          timestamp: now
        };
      }

      await setCourseCache({ ...courseCache, ...newCacheData });
    }

    // Step 5: Dashboard fallback
    const dashAssigns = extractAssignLinksFromPage(document);
    if (dashAssigns.length > 0) {
      const newAssigns = dashAssigns.filter(a => !seenIds.has('assign_' + a.id));
      for (const item of newAssigns) {
        try {
          const doc = await fetchDoc(item.url);
          if (!doc) continue;

          let deadline = null;
          let submissionStatus = 'unknown';
          const rows = doc.querySelectorAll('table tr');
          for (const row of rows) {
            const cells = row.querySelectorAll('td, th');
            if (cells.length < 2) continue;
            const label = cells[0].textContent.toLowerCase().trim();
            const val = cells[1].textContent.trim();
            if (label === 'due date' || label === 'due' || label.includes('batas') || label.includes('waktu berakhir')) {
              deadline = parseMoodleDate(val);
            }
            if (label === 'submission status' || label === 'status pengiriman') {
            }
          }

          if (!deadline) {
            doc.querySelectorAll('p, li, td, span, div, h3, h4').forEach(el => {
              const t = el.childNodes.length <= 3 ? el.textContent.trim() : '';
              if (/^Due:/i.test(t) && t.length < 80 && !deadline) {
                deadline = parseMoodleDate(t.replace(/^Due:\s*/i, ''));
              }
            });
          }

          const titleEl = doc.querySelector('.page-header-headings h1, h1');
          let courseName = null;
          const crumbs = doc.querySelectorAll('.breadcrumb-item a, nav[aria-label="breadcrumb"] a');
          for (const c of crumbs) {
            const t = c.textContent.trim();
            if (t && t.length > 3 && !['home', 'my courses', 'dashboard', 'beranda', 'moodle'].includes(t.toLowerCase())) {
              courseName = t;
            }
          }

          allAssignments.push({
            id: 'assign_' + item.id,
            url: item.url,
            title: titleEl ? titleEl.textContent.trim() : item.linkText,
            deadline,
            course: courseName || 'BeSmart',
            submissionStatus
          });
        } catch (e) { }
      }
    }

    // Cleanup cache
    const currentCourseSet = new Set(courseIds);
    for (const cid in courseCache) {
      if (!currentCourseSet.has(cid)) {
        delete courseCache[cid];
      }
    }
    await setCourseCache(courseCache);

    console.log(`[BeSmart v3] Done! ${allAssignments.length} assignments (${cacheHits} cached, ${freshFetches} fresh)`);
    sendProgress(`Selesai! ${allAssignments.length} tugas`);

    return {
      assignments: allAssignments,
      stats: { cacheHits, freshFetches, totalCourses: courseIds.length }
    };
  }

  // ---- Run ----

  async function run() {
    if (!detectLogin()) {
      console.log('[BeSmart v3] User not logged in, skipping scrape');
      return;
    }
    console.log('[BeSmart v3] Starting scrape (v6 Moodle 5.2 compatible)...');
    const result = await scrapeAssignments();
    chrome.runtime.sendMessage({
      action: 'assignments',
      data: result.assignments,
      stats: result.stats
    });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'scrape') {
      run().then(() => sendResponse({ ok: true }));
      return true;
    }
  });

  // Auto-run on relevant pages
  const path = window.location.pathname;
  const isOverviewPage = path.includes('/my') || path.includes('/course/view') ||
    path.includes('/my/courses') || path === '/v2/' || path === '/v2' ||
    path.includes('/dashboard');
  if (isOverviewPage) {
    setTimeout(run, 3000); // Slightly longer delay for Moodle 5.x SPA rendering
  }
})();
