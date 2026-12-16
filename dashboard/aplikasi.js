const application = document.querySelector('#application');
const keys = document.querySelector('#keys');
const rows = keys.tBodies[0];
const keysState = document.querySelector('#keys-state');
const appForm = document.querySelector('#new-app');
const keyForm = document.querySelector('#new-key');
const issuedKey = document.querySelector('#issued-key');
const secret = document.querySelector('#secret');
const feedback = document.querySelector('#feedback');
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
});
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
