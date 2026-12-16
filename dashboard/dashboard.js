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
const feedback = document.querySelector('#feedback');
const timeFormat = new Intl.DateTimeFormat('id-ID', {
  dateStyle: 'medium',
  timeStyle: 'medium',
  timeZone: 'Asia/Jakarta',
});
let connected = false;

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

function renderQueue({ pending, completed, jobs }) {
  counts.textContent = `${pending} menunggu · ${completed} selesai`;
  queueState.textContent = jobs.length ? '' : 'Belum ada tugas. Tambahkan tugas untuk mencoba antrean.';
  table.hidden = jobs.length === 0;
  limit.hidden = pending + completed <= jobs.length;
  rows.replaceChildren(...jobs.map(job => {
    const row = document.createElement('tr');
    row.append(
      cell(job.id),
      cell(job.completedAt ? 'Selesai' : 'Menunggu', job.completedAt ? 'job-status done' : 'job-status'),
      cell(timeFormat.format(new Date(job.availableAt))),
    );
    return row;
  }));
}

async function refresh() {
  const [health, queue] = await Promise.allSettled([request('/health'), request('/poc/jobs')]);
  const online = health.status === 'fulfilled' && health.value.ok;
  showStatus(serverStatus, online ? 'Aktif' : 'Putus', online ? 'good' : 'error');
  connected = queue.status === 'fulfilled';
  showStatus(databaseStatus, connected ? 'Terhubung' : 'Belum terhubung', connected ? 'good' : 'error');
  if (connected) {
    renderQueue(queue.value);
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
    await request(`/poc/jobs/${crypto.randomUUID()}`, 'PUT', { delaySeconds: delay.valueAsNumber });
    return 'Tugas sudah masuk antrean.';
  }, 'Menambahkan tugas…', 'Tugas gagal ditambahkan. Muat ulang antrean sebelum mencoba lagi.');
});
drainButton.addEventListener('click', () => {
  void run(async () => {
    const { completed } = await request('/poc/drain', 'POST', {});
    return completed ? `${completed} tugas selesai diproses.` : 'Belum ada tugas yang siap diproses.';
  }, 'Memproses antrean…', 'Antrean gagal diproses. Coba lagi.');
});
refreshButton.click();
void request('/admin/session').then(({ role }) => {
  document.querySelector('#queue-actions').hidden = role !== 'admin';
}).catch(() => {});
