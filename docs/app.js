const INITIAL_RECORDS = [
  {
    id: 'APR-1042',
    action: 'Publish staging release tag v0.9.4',
    source: 'release-bot (fictional)',
    rule: 'require-human-signoff: release-tag',
    capturedAt: '2026-12-18 14:22 UTC',
    status: 'pending',
    highImpact: true,
    rationale: 'Fictional sample capture record paused by the approval plugin before creating a staging release tag.',
    audit: 'Awaiting operator decision.'
  },
  {
    id: 'APR-1041',
    action: 'Rotate sandbox webhook signing key',
    source: 'ops-agent (fictional)',
    rule: 'require-human-signoff: key-rotation',
    capturedAt: '2026-12-18 13:50 UTC',
    status: 'pending',
    highImpact: true,
    rationale: 'Fictional sample capture record for rotating a local test webhook secret.',
    audit: 'Awaiting operator decision.'
  },
  {
    id: 'APR-1039',
    action: 'Create demo repository sandbox-alpha',
    source: 'scaffold-bot (fictional)',
    rule: 'require-human-signoff: repo-create',
    capturedAt: '2026-12-18 09:10 UTC',
    status: 'approved',
    highImpact: false,
    rationale: 'Fictional sample record illustrating a completed approval in decision history.',
    audit: 'Approved by demo-operator at 09:14 UTC (recorded in approval ledger).'
  },
  {
    id: 'APR-1036',
    action: 'Prune archived test fixture bucket',
    source: 'cleanup-agent (fictional)',
    rule: 'require-human-signoff: destructive-cleanup',
    capturedAt: '2026-12-17 19:40 UTC',
    status: 'rejected',
    highImpact: true,
    rationale: 'Fictional sample record illustrating a rejected action in the audit trail.',
    audit: 'Rejected by demo-operator at 19:45 UTC — fixtures retained until QA closes.'
  }
];

const STATUS_META = {
  pending: { symbol: '●', label: 'Pending', cls: 'pill-pending' },
  approved: { symbol: '✓', label: 'Approved', cls: 'pill-approved' },
  rejected: { symbol: '✕', label: 'Rejected', cls: 'pill-rejected' }
};

let records = INITIAL_RECORDS.map((r) => ({ ...r }));
let activeFilter = 'all';
let selectedId = records[0].id;
let pendingConfirm = null;
let lastChange = null; // { id, prevStatus, prevAudit }

const queueListEl = document.getElementById('queue-list');
const inspectorEl = document.getElementById('inspector-panel');
const liveStatusEl = document.getElementById('live-status');
const undoBtn = document.getElementById('undo-btn');
const filterBtns = Array.from(document.querySelectorAll('.tab-btn[data-filter]'));

function readHashState() {
  const hash = window.location.hash || '';
  const qIndex = hash.indexOf('?');
  if (qIndex === -1) return;
  const params = new URLSearchParams(hash.slice(qIndex + 1));
  const f = params.get('filter');
  if (f && ['all', 'pending', 'approved', 'rejected'].includes(f)) activeFilter = f;
  const id = params.get('id');
  if (id && records.some((r) => r.id === id)) selectedId = id;
}

function syncHashState() {
  try {
    const next = `#preview?filter=${encodeURIComponent(activeFilter)}&id=${encodeURIComponent(selectedId || '')}`;
    if (window.location.hash.startsWith('#preview')) {
      history.replaceState(null, '', next);
    }
  } catch {
    // Ignore history restrictions in sandboxed views
  }
}

function visibleRecords() {
  return records.filter((r) => activeFilter === 'all' || r.status === activeFilter);
}

function updateFilterCounts() {
  const counts = {
    all: records.length,
    pending: records.filter((r) => r.status === 'pending').length,
    approved: records.filter((r) => r.status === 'approved').length,
    rejected: records.filter((r) => r.status === 'rejected').length
  };
  for (const btn of filterBtns) {
    const f = btn.dataset.filter;
    const label = f[0].toUpperCase() + f.slice(1);
    btn.textContent = `${label} (${counts[f]})`;
    btn.setAttribute('aria-selected', String(f === activeFilter));
  }
}

function announce(msg) {
  liveStatusEl.textContent = msg;
  undoBtn.hidden = !lastChange;
}

function animateInspector() {
  inspectorEl.classList.remove('is-updating');
  void inspectorEl.offsetWidth;
  inspectorEl.classList.add('is-updating');
}

function render(animate = false) {
  updateFilterCounts();
  const list = visibleRecords();
  if (!list.some((r) => r.id === selectedId)) {
    selectedId = list[0]?.id || null;
    pendingConfirm = null;
  }

  if (list.length === 0) {
    queueListEl.innerHTML = `
      <li class="empty-state">
        <strong>All caught up</strong>
        <p class="rec-meta" style="margin:4px 0 0">0 fictional records in "${activeFilter}". Switch to All or reset the sample queue.</p>
      </li>`;
  } else {
    queueListEl.innerHTML = list.map((r) => {
      const st = STATUS_META[r.status];
      const current = r.id === selectedId ? 'true' : 'false';
      return `
        <li>
          <button type="button" class="queue-item-btn" data-select="${r.id}" aria-current="${current}" aria-label="Inspect ${r.id}: ${r.action} (${st.label})">
            <span class="queue-row-top">
              <span class="rec-id">${r.id}</span>
              <span class="pill ${st.cls}"><span aria-hidden="true">${st.symbol}</span> ${st.label}</span>
            </span>
            <span class="rec-title">${r.action}</span>
            <span class="rec-meta">${r.source} &middot; ${r.capturedAt}</span>
          </button>
        </li>`;
    }).join('');
  }

  const rec = records.find((r) => r.id === selectedId);
  if (!rec) {
    inspectorEl.innerHTML = `
      <div class="empty-state">
        <strong>No record selected</strong>
        <p class="rec-meta" style="margin:4px 0 0">Choose All or Reset sample to inspect fictional approval records.</p>
      </div>`;
    return;
  }

  const st = STATUS_META[rec.status];
  let actionBlock = '';
  if (rec.status === 'pending') {
    if (pendingConfirm && pendingConfirm.id === rec.id) {
      const verb = pendingConfirm.decision === 'approved' ? 'Approve' : 'Reject';
      actionBlock = `
        <div class="confirm-bar" role="region" aria-label="Confirm fictional decision">
          <p style="margin:0 0 10px"><strong>Step 2 of 2 — Confirm ${verb.toLowerCase()} for ${rec.id}?</strong> High-impact sample records require explicit confirmation before recording a verdict.</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn btn-primary" data-commit="${pendingConfirm.decision}" aria-label="Confirm ${verb} ${rec.id}">Confirm ${verb}</button>
            <button type="button" class="btn" data-cancel-confirm="true">Cancel</button>
          </div>
        </div>`;
    } else {
      actionBlock = `
        <div class="inspector-actions">
          <button type="button" class="btn btn-approve" data-decide="approved" aria-label="Approve ${rec.id}"><span aria-hidden="true">✓</span> Approve ${rec.id}</button>
          <button type="button" class="btn btn-danger" data-decide="rejected" aria-label="Reject ${rec.id}"><span aria-hidden="true">✕</span> Reject ${rec.id}</button>
        </div>`;
    }
  } else {
    actionBlock = `
      <div class="inspector-actions">
        <span class="rec-meta">Decision finalized in this sample view. Use <strong>Reset sample</strong> or <strong>Undo</strong> to replay.</span>
      </div>`;
  }

  const guardBadge = rec.highImpact && rec.status === 'pending'
    ? '<span class="pill pill-guard">2-step confirm guard</span>'
    : '';

  inspectorEl.innerHTML = `
    <div class="queue-row-top">
      <span class="rec-id">${rec.id}</span>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        ${guardBadge}
        <span class="pill ${st.cls}"><span aria-hidden="true">${st.symbol}</span> ${st.label}</span>
      </div>
    </div>
    <h3 style="margin:0">${rec.action}</h3>
    <p style="margin:0;color:var(--hr-muted);font-size:var(--hr-text-sm)">${rec.rationale}</p>
    <dl class="inspector-dl">
      <dt>Requester</dt><dd>${rec.source}</dd>
      <dt>Policy rule</dt><dd><code>${rec.rule}</code></dd>
      <dt>Captured</dt><dd>${rec.capturedAt}</dd>
      <dt>Audit log</dt><dd>${rec.audit}</dd>
    </dl>
    ${actionBlock}
  `;
  if (animate) animateInspector();
  syncHashState();
}

function applyDecision(id, decision) {
  const rec = records.find((r) => r.id === id);
  if (!rec || rec.status !== 'pending') return;
  lastChange = { id: rec.id, prevStatus: rec.status, prevAudit: rec.audit };
  rec.status = decision;
  rec.audit = `${decision === 'approved' ? 'Approved' : 'Rejected'} in local sample preview (fictional state only).`;
  pendingConfirm = null;
  announce(`${rec.id} marked ${decision} in fictional concept preview.`);
  render(true);
}

filterBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    activeFilter = btn.dataset.filter;
    pendingConfirm = null;
    announce(`Showing ${activeFilter} sample records.`);
    render(true);
  });
});

undoBtn.addEventListener('click', () => {
  if (!lastChange) return;
  const rec = records.find((r) => r.id === lastChange.id);
  if (rec) {
    rec.status = lastChange.prevStatus;
    rec.audit = lastChange.prevAudit;
    selectedId = rec.id;
  }
  const id = lastChange.id;
  lastChange = null;
  announce(`Reverted sample verdict on ${id}.`);
  render(true);
});

document.getElementById('reset-demo').addEventListener('click', () => {
  records = INITIAL_RECORDS.map((r) => ({ ...r }));
  activeFilter = 'all';
  selectedId = records[0].id;
  pendingConfirm = null;
  lastChange = null;
  announce('Fictional sample queue reset to initial state.');
  render(true);
});

queueListEl.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-select]');
  if (!btn) return;
  selectedId = btn.dataset.select;
  pendingConfirm = null;
  announce(`Inspecting ${selectedId}.`);
  render(true);
});

inspectorEl.addEventListener('click', (e) => {
  const decideBtn = e.target.closest('button[data-decide]');
  if (decideBtn) {
    const rec = records.find((r) => r.id === selectedId);
    if (!rec) return;
    if (rec.highImpact) {
      pendingConfirm = { id: rec.id, decision: decideBtn.dataset.decide };
      announce(`Step 2 of 2: confirm ${decideBtn.dataset.decide === 'approved' ? 'approval' : 'rejection'} for ${rec.id}.`);
      render(false);
    } else {
      applyDecision(rec.id, decideBtn.dataset.decide);
    }
    return;
  }
  const commitBtn = e.target.closest('button[data-commit]');
  if (commitBtn) {
    applyDecision(selectedId, commitBtn.dataset.commit);
    return;
  }
  if (e.target.closest('button[data-cancel-confirm]')) {
    pendingConfirm = null;
    announce('Confirmation canceled.');
    render(false);
  }
});

// Keyboard shortcuts: j/k move, 1-4 filter, a approve, r reject, Escape cancel
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
  const filterMap = { '1': 'all', '2': 'pending', '3': 'approved', '4': 'rejected' };
  if (filterMap[e.key]) {
    activeFilter = filterMap[e.key];
    pendingConfirm = null;
    announce(`Filtered to ${activeFilter} records.`);
    render(true);
    return;
  }
  const list = visibleRecords();
  const idx = list.findIndex((r) => r.id === selectedId);
  if (e.key === 'j' && list.length) {
    selectedId = list[(idx + 1) % list.length].id;
    pendingConfirm = null;
    announce(`Selected ${selectedId}.`);
    render(true);
  } else if (e.key === 'k' && list.length) {
    selectedId = list[(idx - 1 + list.length) % list.length].id;
    pendingConfirm = null;
    announce(`Selected ${selectedId}.`);
    render(true);
  } else if (e.key === 'a' && selectedId) {
    const rec = records.find((r) => r.id === selectedId);
    if (rec && rec.status === 'pending') {
      pendingConfirm = { id: rec.id, decision: 'approved' };
      announce(`Step 2 of 2: press Confirm Approve for ${rec.id}.`);
      render(false);
    }
  } else if (e.key === 'r' && selectedId) {
    const rec = records.find((r) => r.id === selectedId);
    if (rec && rec.status === 'pending') {
      pendingConfirm = { id: rec.id, decision: 'rejected' };
      announce(`Step 2 of 2: press Confirm Reject for ${rec.id}.`);
      render(false);
    }
  } else if (e.key === 'Escape' && pendingConfirm) {
    pendingConfirm = null;
    announce('Confirmation canceled.');
    render(false);
  }
});

// Copy buttons
document.querySelectorAll('button[data-copy]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const target = document.getElementById(btn.dataset.copy);
    if (!target) return;
    try { await navigator.clipboard.writeText(target.textContent.trim()); } catch {}
    const orig = btn.textContent;
    btn.textContent = 'Copied ✓';
    announce(`Copied ${btn.getAttribute('aria-label') || 'snippet'} to clipboard.`);
    setTimeout(() => { btn.textContent = orig; }, 1600);
  });
});

// Theme toggle
const themeBtn = document.getElementById('theme-toggle');
function currentTheme() {
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr) return attr;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function syncThemeLabel() {
  const dark = currentTheme() === 'dark';
  themeBtn.textContent = dark ? 'Light theme' : 'Dark theme';
  themeBtn.setAttribute('aria-pressed', String(dark));
}
themeBtn.addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  syncThemeLabel();
  announce(`Switched to ${next} theme.`);
});

readHashState();
syncThemeLabel();
render(false);
