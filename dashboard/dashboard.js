const serverStatus = document.querySelector('#server-status');
const databaseStatus = document.querySelector('#database-status');
const counts = document.querySelector('#counts');
const queueState = document.querySelector('#queue-state');
const table = document.querySelector('#jobs');
const rows = table.tBodies[0];
const limit = document.querySelector('#limit');
const refreshButton = document.querySelector('#refresh');
const createButton = document.querySelector('#create-button');
const drainButton = document.querySelector('#drain');
const form = document.querySelector('#create');
const delay = document.querySelector('#delay');
const failOnce = document.querySelector('#fail-once');
const feedback = document.querySelector('#feedback');
const compose = document.querySelector('#compose');
const webhooksEnabled = document.body.dataset.webhooks === 'enabled';
const autoDrainEnabled = document.body.dataset.autoDrain === 'enabled';
const timeFormat = new Intl.DateTimeFormat('id-ID', {
  dateStyle: 'medium',
  timeStyle: 'medium',
  timeZone: 'Asia/Jakarta',
});
let connected = false;
const labels = { pending: 'Menunggu', processing: 'Diproses', completed: 'Selesai', failed: 'Gagal' };
const deliveryLabels = { pending: 'Menunggu pengiriman', delivered: 'Terkirim', failed: 'Gagal dikirim', cancelled: 'Dibatalkan' };

async function request(path, method = 'GET', body) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, { method, headers, body: JSON.stringify(body), cache: 'no-store' });
  if (response.status === 401) location.assign('/admin/login');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function showStatus(element, text, tone) {
  element.textContent = text;
  element.dataset.tone = tone;
}

function cell(text, className) {
  const element = document.createElement('td');
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function detail(element, text) {
  const line = document.createElement('div');
  line.className = 'job-detail';
  line.textContent = text;
  element.append(line);
}

function webhookDetails(job, open) {
  const panel = document.createElement('details');
  panel.className = 'job-webhooks';
  const summary = document.createElement('summary');
  summary.textContent = 'Riwayat webhook';
  const content = document.createElement('div');
  content.setAttribute('role', 'status');
  panel.append(summary, content);
  let lastHistory;
  panel.addEventListener('toggle', async () => {
    if (!panel.open) return;
    if (lastHistory === undefined) content.textContent = 'Memuat pengiriman…';
    try {
      const history = await request(`/poc/jobs/${job.id}/webhooks`);
      const snapshot = JSON.stringify(history);
      if (snapshot === lastHistory) return;
      lastHistory = snapshot;
      content.textContent = history.length ? '' : 'Belum ada event webhook untuk tugas ini.';
      let eventId;
      for (const entry of history) {
        if (eventId !== entry.id) {
          eventId = entry.id;
          detail(content, `Tugas ${labels[entry.jobStatus].toLowerCase()} · ${deliveryLabels[entry.status]}`);
          detail(content, `Event ${eventId}`);
        }
        if (entry.attempt !== null) {
          const result = entry.httpStatus ? `HTTP ${entry.httpStatus}` : 'Tanpa respons HTTP';
          detail(content, `Percobaan ${entry.attempt} · ${result} · ${timeFormat.format(new Date(entry.attemptedAt))}`);
        }
      }
    } catch {
      lastHistory = undefined;
      content.textContent = 'Riwayat gagal dimuat. Tutup lalu buka kembali untuk mencoba lagi.';
    }
  });
  panel.open = open;
  return panel;
}

function renderQueue({ pending, completed, failed, jobs }, role) {
  counts.textContent = `${pending} aktif · ${completed} selesai · ${failed} gagal`;
  queueState.textContent = jobs.length ? '' : 'Belum ada tugas dalam antrean.';
  table.hidden = jobs.length === 0;
  limit.hidden = pending + completed + failed <= jobs.length;
  const panels = new Map([...rows.querySelectorAll('.job-webhooks')].map(panel => [panel.closest('tr').id, panel]));
  rows.replaceChildren(...jobs.map(job => {
    const row = document.createElement('tr');
    row.id = `job-${job.id}`;
    const selected = location.hash === `#${row.id}`;
    if (selected) row.className = 'selected-job';
    const identity = cell(job.id);
    detail(identity, job.applicationName ?? 'Panel');
    if (job.templateName) detail(identity, job.templateName);
    const status = cell(labels[job.status], job.status === 'completed' ? 'job-status done' : 'job-status');
    detail(status, `${job.attempts} percobaan tercatat`);
    if (job.lastFailure === 'simulated_failure') detail(status, 'Kegagalan terakhir: simulasi pengiriman.');
    if (job.status === 'failed' && role === 'admin') {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'secondary job-retry';
      retry.textContent = 'Ulangi';
      retry.setAttribute('aria-label', `Ulangi tugas ${job.id}`);
      retry.addEventListener('click', () => void run(async () => {
        await request(`/poc/jobs/${job.id}/retry`, 'POST', {});
        return 'Tugas kembali ke antrean.';
      }, 'Menjadwalkan ulang…', 'Gagal menjadwalkan ulang. Muat ulang untuk melihat status tugas.'));
      status.append(retry);
    }
    if (webhooksEnabled && job.applicationName) {
      const panel = panels.get(row.id) ?? webhookDetails(job, selected);
      status.append(panel);
      if (panels.has(row.id) && panel.open) panel.dispatchEvent(new Event('toggle'));
    }
    const time = cell('');
    detail(time, `Jadwal ${timeFormat.format(new Date(job.availableAt))}`);
    if (job.completedAt) detail(time, `Selesai ${timeFormat.format(new Date(job.completedAt))}`);
    row.append(identity, status, time);
    return row;
  }));
}

async function refresh(automatic = false) {
  const selectedJob = /^#job-([0-9a-f-]{36})$/.exec(location.hash)?.[1];
  const queuePath = selectedJob ? `/poc/jobs?job=${selectedJob}` : '/poc/jobs';
  const [health, queue, session] = await Promise.allSettled([
    request('/health'), request(queuePath), request('/admin/session'),
  ]);
  if (automatic && (refreshButton.disabled || rows.contains(document.activeElement))) return;
  const role = session.status === 'fulfilled' ? session.value.role : undefined;
  document.querySelector('#queue-actions').hidden = role !== 'admin';
  compose.hidden = role !== 'admin';
  const online = health.status === 'fulfilled' && health.value.ok;
  showStatus(serverStatus, online ? 'Aktif' : 'Putus', online ? 'good' : 'error');
  connected = queue.status === 'fulfilled';
  if (automatic) createButton.disabled = drainButton.disabled = !connected;
  showStatus(databaseStatus, connected ? 'Terhubung' : 'Belum terhubung', connected ? 'good' : 'error');
  if (connected) {
    renderQueue(queue.value, role);
  } else {
    table.hidden = true;
    limit.hidden = true;
    counts.textContent = 'Antrean tidak tersedia';
    queueState.textContent = online
      ? 'Koneksi database gagal. Coba muat ulang antrean.'
      : 'Server tidak merespons. Coba lagi nanti.';
  }
}

async function run(action, pendingMessage, errorMessage) {
  if (refreshButton.disabled) return;
  refreshButton.disabled = createButton.disabled = drainButton.disabled = true;
  showStatus(feedback, pendingMessage, '');
  try {
    const message = await action();
    showStatus(feedback, message, 'good');
  } catch {
    showStatus(feedback, errorMessage, 'error');
  } finally {
    await refresh();
    refreshButton.disabled = false;
    createButton.disabled = drainButton.disabled = !connected;
  }
}

refreshButton.addEventListener('click', () => void run(async () => '', 'Memuat antrean…', 'Gagal memuat antrean.'));
form.addEventListener('submit', event => {
  event.preventDefault();
  void run(async () => {
    await request(`/poc/jobs/${crypto.randomUUID()}`, 'PUT', {
      delaySeconds: delay.valueAsNumber, failOnce: failOnce.checked,
    });
    return 'Tugas sudah masuk antrean.';
  }, 'Menambahkan tugas…', 'Tugas gagal ditambahkan. Muat ulang antrean sebelum mencoba lagi.');
});
drainButton.addEventListener('click', () => {
  void run(async () => {
    const { completed, failed } = await request('/poc/drain', 'POST', {});
    if (failed) return `${completed} tugas selesai, ${failed} gagal.`;
    return completed ? `${completed} tugas selesai diproses.` : 'Belum ada tugas yang siap diproses.';
  }, 'Memproses antrean…', 'Antrean gagal diproses. Coba lagi.');
});
void run(async () => '', 'Memuat antrean…', 'Gagal memuat antrean.').then(() => {
  if (location.hash.startsWith('#job-')) {
    document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'nearest' });
  }
});

if (autoDrainEnabled) {
  document.querySelector('#auto-drain-status').hidden = false;
  const refreshAutomatically = async () => {
    if (!document.hidden && !refreshButton.disabled && !rows.contains(document.activeElement)) {
      await refresh(true);
    }
    setTimeout(refreshAutomatically, 5000);
  };
  setTimeout(refreshAutomatically, 5000);
}
