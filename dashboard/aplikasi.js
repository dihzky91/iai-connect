const application = document.querySelector('#application');
const keys = document.querySelector('#keys');
const rows = keys.tBodies[0];
const keysState = document.querySelector('#keys-state');
const appForm = document.querySelector('#new-app');
const keyForm = document.querySelector('#new-key');
const issuedKey = document.querySelector('#issued-key');
const secret = document.querySelector('#secret');
const feedback = document.querySelector('#feedback');
const webhook = document.querySelector('[data-webhooks="enabled"]');
const base = '/admin/api/applications';
let entries = [];

async function request(path = '', method = 'GET', body) {
  const response = await fetch(base + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (response.status === 401) location.assign('/admin/login');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.status === 204 ? undefined : response.json();
}

function renderKeys() {
  const selected = entries.filter(key => key.applicationId === application.value);
  keys.hidden = !selected.length;
  keyForm.hidden = !application.value;
  keysState.textContent = !application.value ? 'Daftarkan aplikasi untuk membuat API key.'
    : selected.length ? '' : 'Aplikasi ini belum memiliki API key.';
  rows.replaceChildren(...selected.map(key => {
    const row = document.createElement('tr');
    row.insertCell().textContent = key.label;
    row.insertCell().textContent = key.revoked ? 'Dicabut' : 'Aktif';
    const actions = row.insertCell();
    if (!key.revoked) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = 'Cabut';
      button.setAttribute('aria-label', `Cabut API key ${key.label}`);
      button.addEventListener('click', () => {
        if (!confirm(`Cabut API key “${key.label}”?`)) return;
        void run(button, async () => {
          await request(`/keys/${key.id}`, 'DELETE');
          await refresh();
          return 'API key dicabut.';
        });
      });
      actions.append(button);
    }
    return row;
  }));
}

async function refresh(preferred = application.value) {
  const result = await request();
  entries = result.keys;
  application.replaceChildren(...result.applications.map(app => new Option(app.name, app.id)));
  if (result.applications.some(app => app.id === preferred)) application.value = preferred;
  application.disabled = !result.applications.length;
  renderKeys();
  if (webhook) void loadWebhook();
}

async function run(button, action) {
  button.disabled = true;
  feedback.textContent = 'Menyimpan…';
  try {
    feedback.textContent = await action();
  } catch {
    feedback.textContent = 'Perubahan belum bisa dikonfirmasi. Muat ulang halaman sebelum mencoba lagi.';
  } finally {
    button.disabled = false;
  }
}

application.addEventListener('change', () => {
  secret.value = '';
  issuedKey.hidden = true;
  renderKeys();
  if (webhook) void loadWebhook();
});

async function loadWebhook() {
  webhook.hidden = !application.value;
  if (webhook.hidden) return;
  const appId = application.value;
  const urlInput = document.querySelector('#webhook-url');
  const secretInput = document.querySelector('#webhook-secret');
  const history = document.querySelector('#webhook-history');
  const status = document.querySelector('#webhook-feedback');
  const save = document.querySelector('#webhook-form button[type="submit"]');
  const disable = document.querySelector('#disable-webhook');
  save.disabled = true;
  disable.disabled = true;
  urlInput.value = '';
  secretInput.value = '';
  history.replaceChildren();
  status.textContent = 'Memuat webhook…';
  try {
    const result = await request(`/${appId}/webhook`);
    if (appId !== application.value) return;
    const labels = { pending: 'Menunggu', delivered: 'Terkirim', failed: 'Gagal dikirim', cancelled: 'Dibatalkan' };
    urlInput.value = result.url;
    history.replaceChildren(...result.history.map(event => {
      const item = document.createElement('li');
      const job = event.jobStatus === 'completed' ? 'Tugas selesai' : 'Tugas gagal';
      const response = event.httpStatus ? ` · HTTP ${event.httpStatus}` : '';
      item.textContent = `${job} · ${labels[event.status]} · ${event.attempts} percobaan${response}`;
      return item;
    }));
    status.textContent = result.history.length ? '' : 'Belum ada pengiriman webhook.';
    disable.disabled = !result.url;
    save.disabled = false;
  } catch {
    if (appId === application.value) status.textContent = 'Gagal memuat webhook.';
  }
}

if (webhook) {
  const form = document.querySelector('#webhook-form');
  const disable = document.querySelector('#disable-webhook');
  const save = form.querySelector('button[type="submit"]');
  const status = document.querySelector('#webhook-feedback');
  async function updateWebhook(url, signingSecret) {
    const appId = application.value;
    save.disabled = true;
    const wasDisabled = disable.disabled;
    disable.disabled = true;
    try {
      await request(`/${appId}/webhook`, 'PUT', { url, secret: signingSecret });
    } catch {
      if (appId === application.value) {
        status.textContent = 'Gagal menyimpan webhook. Periksa URL dan secret.';
        save.disabled = false;
        disable.disabled = wasDisabled;
      }
      return;
    }
    if (appId !== application.value) return;
    await loadWebhook();
    if (appId === application.value && !save.disabled) {
      status.textContent = url ? 'Webhook disimpan.' : 'Webhook dinonaktifkan.';
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    void updateWebhook(document.querySelector('#webhook-url').value, document.querySelector('#webhook-secret').value);
  });
  disable.addEventListener('click', () => void updateWebhook('', ''));
  document.querySelector('#refresh-webhook').addEventListener('click', () => void loadWebhook());
}
appForm.addEventListener('submit', event => {
  event.preventDefault();
  void run(appForm.querySelector('button'), async () => {
    const { id } = await request('', 'POST', { name: document.querySelector('#app-name').value });
    appForm.reset();
    secret.value = '';
    issuedKey.hidden = true;
    await refresh(id);
    return 'Aplikasi ditambahkan.';
  });
});
keyForm.addEventListener('submit', event => {
  event.preventDefault();
  void run(keyForm.querySelector('button'), async () => {
    const appId = application.value;
    const { key } = await request(`/${appId}/keys`, 'POST', { label: document.querySelector('#label').value });
    keyForm.reset();
    secret.value = key;
    issuedKey.hidden = false;
    await refresh(appId);
    secret.focus();
    secret.select();
    return 'API key dibuat.';
  });
});
void refresh().catch(() => {
  keysState.textContent = 'Gagal memuat aplikasi. Coba muat ulang halaman.';
});
