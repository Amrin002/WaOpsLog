const SIM_PRESETS = {
  pattern1: {
    sender: 'NSD Surveillance',
    message: 'Remind POP KLABRG Alarm Input Voltage Down sudah 22 menit',
  },
  pattern2: {
    sender: 'NCC Operasional',
    message:
      'Rekan Mapua, remind alarm input voltage down ABNPSO saat ini sudah 1 jam 13 menit',
  },
  pattern3: {
    sender: 'OpsBot NMS',
    message: [
      '🚨 TIKET BARU · Non Service Impact',
      'TIC-13497-2026',
      'POP ABNPSO ALARM INPUT VOLTAGE DOWN',
      'Area: MPA',
      'Node: ABNPSORE01',
      'Dibuat: 18 Dec 2026 01:30 WIB',
    ].join('\n'),
  },
  ignoreClosed: {
    sender: 'NSD Surveillance',
    message: '✅ TIKET CLOSED · POP KLABRG ALARM INPUT VOLTAGE DOWN · alarm clear',
  },
};

const state = {
  snapshot: null,
  alarmFilter: 'ALL',
  pollTimer: null,
  toastTimer: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateTime(ts) {
  if (!ts) return '-';
  return new Date(ts).toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatDuration(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h > 0 && m > 0) return `${h} jam ${m} mnt`;
  if (h > 0) return `${h} jam`;
  return `${m} mnt`;
}

function showToast(message, variant = 'amber') {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast ${variant === 'emerald' ? 'toast-emerald' : variant === 'danger' ? 'toast-danger' : ''}`;
  el.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.add('hidden'), 4500);
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  if (res.status === 401) {
    showLoginScreen();
    throw new Error('Sesi berakhir, silakan login ulang');
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.message || `HTTP ${res.status}`);
  }
  return data;
}

function showLoginScreen(authMode = 'PIN') {
  clearInterval(state.pollTimer);
  $('app-shell').classList.add('hidden');
  $('login-screen').classList.remove('hidden');
  if (authMode === 'BASIC' || authMode === 'PIN_OR_BASIC') {
    $('login-user-wrap').classList.remove('hidden');
  }
  $('login-pin').focus();
}

function showDashboard(authEnabled) {
  $('login-screen').classList.add('hidden');
  $('app-shell').classList.remove('hidden');
  $('btn-logout').classList.toggle('hidden', !authEnabled);
}

function renderKpis(snap) {
  $('stat-active').textContent = String(snap.stats.activeAlarms);
  $('stat-cleared').textContent = String(snap.stats.clearedAlarms);
  $('stat-pops').textContent = String(snap.stats.registeredPops);
  $('stat-pop-mode').textContent = snap.settings.onlyRegisteredPops
    ? 'Mode: Hanya POP Terdaftar'
    : 'Mode: Semua POP';
  $('stat-ntfy').textContent = snap.settings.ntfyTopicUrl ? 'AKTIF' : 'OFF';
  $('stat-ntfy').style.color = snap.settings.ntfyTopicUrl
    ? 'var(--emerald)'
    : 'var(--text-muted)';
  $('stat-dedup').textContent = `Dedup window: ${snap.settings.dedupWindowMinutes} menit`;
}

function renderAlarms(snap) {
  const container = $('alarms-list');
  const filtered = snap.alarms.filter((alarm) => {
    if (state.alarmFilter === 'ACTIVE') return alarm.status === 'ACTIVE';
    if (state.alarmFilter === 'CLEARED') return alarm.status === 'CLEARED';
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        Belum ada alarm PLN OFF pada filter ini.<br/>
        Coba buka tab <strong>Simulator Webhook</strong> untuk menguji 3 pola pesan alarm.
      </div>
    `;
    return;
  }

  container.innerHTML = filtered
    .map((alarm) => {
      const isCleared = alarm.status === 'CLEARED';
      const location = [alarm.area, alarm.kota].filter(Boolean).join(' · ') || 'POP Belum Dimapping';
      return `
        <article class="alarm-card ${isCleared ? 'cleared' : ''}">
          <div class="alarm-top">
            <div>
              <div class="alarm-site">POP ${escapeHtml(alarm.site)}</div>
              <div class="alarm-location">${escapeHtml(location)}</div>
            </div>
            <div class="row-gap">
              ${
                alarm.remindCount > 1
                  ? `<span class="badge badge-muted">Remind ×${alarm.remindCount}</span>`
                  : ''
              }
              <span class="badge ${isCleared ? 'badge-emerald' : 'badge-amber'}">
                ${isCleared ? 'PLN ON / CLEAR' : 'PLN OFF / AKTIF'}
              </span>
            </div>
          </div>

          <div class="alarm-meta">
            <div>
              <div class="meta-label">Estimasi Down</div>
              <div class="meta-val">${escapeHtml(formatDateTime(alarm.downTs))}</div>
            </div>
            <div>
              <div class="meta-label">Durasi</div>
              <div class="meta-val">${escapeHtml(formatDuration(alarm.minutes))}</div>
            </div>
            <div>
              <div class="meta-label">Pengirim</div>
              <div class="meta-val">${escapeHtml(alarm.sender || '-')}</div>
            </div>
            <div>
              <div class="meta-label">ntfy / Pola</div>
              <div class="meta-val">${escapeHtml(alarm.ntfyStatus || '-')} · ${escapeHtml(alarm.pattern || '-')}</div>
            </div>
          </div>

          <div class="alarm-msg">${escapeHtml(alarm.summary || alarm.rawMessage)}</div>

          <div class="alarm-actions">
            <a href="${escapeHtml(alarm.deepLink)}" class="btn btn-amber btn-sm">
              Buka di OpsLog
            </a>
            <button type="button" class="btn btn-ghost btn-sm" data-copy-link="${escapeHtml(alarm.deepLink)}">
              Salin Link
            </button>
            ${
              !isCleared
                ? `<button type="button" class="btn btn-emerald btn-sm" data-clear-alarm="${escapeHtml(alarm.id)}">Tandai Clear / Reset Dedup</button>`
                : `<button type="button" class="btn btn-danger btn-sm" data-delete-alarm="${escapeHtml(alarm.id)}">Hapus</button>`
            }
          </div>
        </article>
      `;
    })
    .join('');
}

function renderPops(snap) {
  $('toggle-only-registered').checked = Boolean(snap.settings.onlyRegisteredPops);
  const tbody = $('pop-table-body');
  if (snap.popMappings.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="muted">Belum ada POP terdaftar.</td></tr>';
    return;
  }

  tbody.innerHTML = snap.popMappings
    .map(
      (pop) => `
      <tr>
        <th scope="row">${escapeHtml(pop.site)}</th>
        <td>${escapeHtml(pop.area || '-')}</td>
        <td>${escapeHtml(pop.kota || '-')}</td>
        <td>
          <div class="row-gap">
            <button type="button" class="btn btn-ghost btn-sm" data-edit-pop="${escapeHtml(pop.site)}">Edit</button>
            <button type="button" class="btn btn-danger btn-sm" data-delete-pop="${escapeHtml(pop.site)}">Hapus</button>
          </div>
        </td>
      </tr>
    `
    )
    .join('');
}

function renderSettingsAndLogs(snap) {
  // Jangan timpa input jika user sedang mengetik di form pengaturan
  const activeTag = document.activeElement?.id || '';
  if (!activeTag.startsWith('set-')) {
    $('set-keywords').value = (snap.settings.senderKeywords || []).join(', ');
    $('set-dedup').value = String(snap.settings.dedupWindowMinutes || 120);
    $('set-ntfy-url').value = snap.settings.ntfyTopicUrl || '';
    $('set-ntfy-token').value = snap.settings.ntfyToken || '';
  }

  const tbody = $('log-table-body');
  if (!snap.webhookLogs || snap.webhookLogs.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="muted">Belum ada log webhook masuk.</td></tr>';
    return;
  }

  tbody.innerHTML = snap.webhookLogs
    .map((log) => {
      const badgeClass =
        log.action === 'TRIGGERED'
          ? 'badge-amber'
          : log.action === 'DEDUPED'
            ? 'badge-emerald'
            : log.action === 'INVALID_SIGNATURE'
              ? 'badge-danger'
              : 'badge-muted';
      return `
        <tr>
          <th scope="row">${escapeHtml(formatDateTime(log.timestamp))}</th>
          <td><span class="badge ${badgeClass}">${escapeHtml(log.action)}</span></td>
          <td>${escapeHtml(log.site ? `POP ${log.site}` : '-')} <span class="muted">(${escapeHtml(log.sender || '-')})</span></td>
          <td>
            <div><strong>${escapeHtml(log.reason || '')}</strong></div>
            <div class="muted">${escapeHtml(log.preview || '')}</div>
          </td>
        </tr>
      `;
    })
    .join('');
}

async function refreshState() {
  try {
    const snap = await apiFetch('/api/state');
    state.snapshot = snap;
    renderKpis(snap);
    renderAlarms(snap);
    renderPops(snap);
    renderSettingsAndLogs(snap);
  } catch (err) {
    console.error(err);
  }
}

function bindEvents() {
  // Tabs
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      document.querySelectorAll('.tab').forEach((t) => {
        const isActive = t.dataset.tab === target;
        t.classList.toggle('active', isActive);
        t.setAttribute('aria-selected', String(isActive));
      });
      document.querySelectorAll('.tab-panel').forEach((panel) => {
        panel.classList.toggle('hidden', panel.id !== `panel-${target}`);
      });
    });
  });

  // Login Form
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').classList.add('hidden');
    try {
      await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          pin: $('login-pin').value,
          username: $('login-user').value,
          password: $('login-pin').value,
        }),
      });
      $('login-pin').value = '';
      await initApp();
    } catch (err) {
      $('login-error').textContent = err.message;
      $('login-error').classList.remove('hidden');
    }
  });

  $('btn-logout').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    showLoginScreen();
  });

  $('btn-refresh').addEventListener('click', () => {
    refreshState();
    showToast('Data diperbarui', 'emerald');
  });

  // Filter chips
  document.querySelectorAll('[data-alarm-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.alarmFilter = chip.dataset.alarmFilter;
      document.querySelectorAll('[data-alarm-filter]').forEach((c) => {
        c.classList.toggle('active', c === chip);
      });
      if (state.snapshot) renderAlarms(state.snapshot);
    });
  });

  // Clear all active alarms
  $('btn-clear-all').addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/alarms/clear-all', { method: 'POST' });
      showToast(`${res.cleared} alarm aktif ditandai Clear & dedup di-reset.`, 'emerald');
      await refreshState();
    } catch (err) {
      showToast(err.message, 'danger');
    }
  });

  // Delegated Alarm Actions
  $('alarms-list').addEventListener('click', async (e) => {
    const clearBtn = e.target.closest('[data-clear-alarm]');
    if (clearBtn) {
      try {
        await apiFetch(`/api/alarms/${encodeURIComponent(clearBtn.dataset.clearAlarm)}/clear`, {
          method: 'POST',
        });
        showToast('Alarm ditandai Clear & dedup POP di-reset.', 'emerald');
        await refreshState();
      } catch (err) {
        showToast(err.message, 'danger');
      }
      return;
    }

    const delBtn = e.target.closest('[data-delete-alarm]');
    if (delBtn) {
      try {
        await apiFetch(`/api/alarms/${encodeURIComponent(delBtn.dataset.deleteAlarm)}`, {
          method: 'DELETE',
        });
        showToast('Riwayat alarm dihapus.', 'emerald');
        await refreshState();
      } catch (err) {
        showToast(err.message, 'danger');
      }
      return;
    }

    const copyBtn = e.target.closest('[data-copy-link]');
    if (copyBtn) {
      try {
        await navigator.clipboard.writeText(copyBtn.dataset.copyLink);
        showToast('Deep link opslog://alert disalin ke clipboard.', 'emerald');
      } catch {
        showToast(copyBtn.dataset.copyLink);
      }
    }
  });

  // Simulator Presets
  document.querySelectorAll('.sim-preset').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const preset = SIM_PRESETS[btn.dataset.preset];
      if (!preset) return;
      $('sim-sender').value = preset.sender;
      $('sim-message').value = preset.message;
      await runSimulation(preset.sender, preset.message);
    });
  });

  $('sim-custom-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await runSimulation($('sim-sender').value, $('sim-message').value);
  });

  // POP Mapping Form
  $('pop-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/pops', {
        method: 'PUT',
        body: JSON.stringify({
          site: $('pop-site').value,
          area: $('pop-area').value,
          kota: $('pop-kota').value,
        }),
      });
      showToast(`Mapping POP ${res.pop.site} disimpan.`, 'emerald');
      $('pop-form').reset();
      await refreshState();
    } catch (err) {
      showToast(err.message, 'danger');
    }
  });

  $('pop-reset-btn').addEventListener('click', () => $('pop-form').reset());

  $('toggle-only-registered').addEventListener('change', async (e) => {
    try {
      await apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ onlyRegisteredPops: e.target.checked }),
      });
      showToast(
        e.target.checked
          ? 'Filter aktif: Hanya POP Terdaftar yang diproses.'
          : 'Filter nonaktif: Semua POP diproses.',
        'emerald'
      );
      await refreshState();
    } catch (err) {
      showToast(err.message, 'danger');
    }
  });

  $('pop-table-body').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-pop]');
    if (editBtn && state.snapshot) {
      const pop = state.snapshot.popMappings.find((p) => p.site === editBtn.dataset.editPop);
      if (pop) {
        $('pop-site').value = pop.site;
        $('pop-area').value = pop.area;
        $('pop-kota').value = pop.kota;
        $('pop-site').focus();
      }
      return;
    }

    const delBtn = e.target.closest('[data-delete-pop]');
    if (delBtn) {
      try {
        await apiFetch(`/api/pops/${encodeURIComponent(delBtn.dataset.deletePop)}`, {
          method: 'DELETE',
        });
        showToast(`POP ${delBtn.dataset.deletePop} dihapus.`, 'emerald');
        await refreshState();
      } catch (err) {
        showToast(err.message, 'danger');
      }
    }
  });

  // Settings Form
  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          senderKeywords: $('set-keywords').value,
          dedupWindowMinutes: Number($('set-dedup').value),
          ntfyTopicUrl: $('set-ntfy-url').value,
          ntfyToken: $('set-ntfy-token').value,
        }),
      });
      showToast('Pengaturan disimpan.', 'emerald');
      await refreshState();
    } catch (err) {
      showToast(err.message, 'danger');
    }
  });

  $('btn-test-ntfy').addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/ntfy/test', { method: 'POST' });
      showToast(`Push ntfy berhasil: ${res.message}`, 'emerald');
    } catch (err) {
      showToast(`Gagal kirim ntfy: ${err.message}`, 'danger');
    }
  });
}

async function runSimulation(sender, message) {
  try {
    const res = await apiFetch('/api/simulate', {
      method: 'POST',
      body: JSON.stringify({
        sender,
        message,
        sendNtfy: $('sim-send-ntfy').checked,
      }),
    });
    $('sim-output').textContent = JSON.stringify(res, null, 2);
    const label =
      res.status === 'TRIGGERED'
        ? `Alarm POP ${res.alarm?.site} terpicu!`
        : res.status === 'DEDUPED'
          ? `POP ${res.alarm?.site} di-dedup (tidak spam ntfy).`
          : `Status: ${res.status} (${res.reason || '-'})`;
    showToast(label, res.status === 'TRIGGERED' ? 'emerald' : 'amber');
    await refreshState();
  } catch (err) {
    $('sim-output').textContent = `Error: ${err.message}`;
    showToast(err.message, 'danger');
  }
}

async function initApp() {
  const status = await fetch('/api/auth/status', { credentials: 'same-origin' }).then((r) =>
    r.json()
  );
  if (status.authEnabled && !status.authenticated) {
    showLoginScreen(status.authMode);
    return;
  }
  showDashboard(status.authEnabled);
  await refreshState();
  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(refreshState, 5000);
}

bindEvents();
initApp();
