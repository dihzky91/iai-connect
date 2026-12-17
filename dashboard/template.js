const base = '/admin/api/templates';
const picker = document.querySelector('#template-select');
const editor = document.querySelector('#template-edit');
const templateForm = document.querySelector('#template-form');
const scheduleForm = document.querySelector('#schedule-form');
const nameInput = document.querySelector('#template-name');
const bodyInput = document.querySelector('#template-body');
const scheduleTime = document.querySelector('#scheduled-at');
const applicationPicker = document.querySelector('#simulation-application');
const timing = document.querySelector('#simulation-timing');
const scheduledFields = document.querySelector('#simulation-schedule');
const resultLink = document.querySelector('#simulation-result');
const variableFields = document.querySelector('#template-variables');
const preview = document.querySelector('#message-preview');
const previewButton = document.querySelector('#preview-button');
const templateFeedback = document.querySelector('#template-feedback');
const scheduleFeedback = document.querySelector('#schedule-feedback');
const state = document.querySelector('#template-state');
let templates = [];
let requestId;

function showTiming() {
  const scheduled = timing.value === 'scheduled';
  scheduledFields.hidden = !scheduled;
  scheduleTime.disabled = !scheduled;
  scheduleTime.required = scheduled;
}

async function request(path = '', method = 'GET', body) {
  const response = await fetch(base + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (response.status === 401) location.assign('/admin/login');
  const data = await response.json();
  if (!response.ok) {
    throw new Error(response.status < 500 ? data.error || 'Periksa isian Anda.' : 'Server gagal menyimpan perubahan.');
  }
  return data;
}

function resetPreview() {
  requestId = undefined;
  preview.hidden = true;
  preview.textContent = '';
}

function showEditor() {
  const template = templates.find(item => item.id === editor.value);
  nameInput.value = template?.name ?? '';
  bodyInput.value = template?.body ?? '';
}

function showSchedule() {
  const template = templates.find(item => item.id === picker.value);
  scheduleForm.hidden = !template || !applicationPicker.value;
  if (!applicationPicker.value) {
    state.textContent = 'Buat aplikasi di menu Aplikasi untuk mengirim simulasi.';
  } else {
    state.textContent = template ? '' : 'Simpan template untuk mengirim simulasi.';
  }
  resetPreview();
  variableFields.replaceChildren(...(template?.variables ?? []).map((name, index) => {
    const field = document.createElement('div');
    const input = document.createElement('input');
    input.id = `variable-${index}`;
    input.name = name;
    input.maxLength = 250;
    input.required = true;
    const label = document.createElement('label');
    label.htmlFor = input.id;
    label.textContent = name;
    field.append(label, input);
    return field;
  }));
}

async function refresh(selected = picker.value, edited = editor.value) {
  templates = await request();
  picker.replaceChildren(...templates.map(item => new Option(item.name, item.id)));
  editor.replaceChildren(new Option('Template baru', ''), ...templates.map(item => new Option(item.name, item.id)));
  if (templates.some(item => item.id === selected)) picker.value = selected;
  if (templates.some(item => item.id === edited)) editor.value = edited;
  picker.disabled = templates.length === 0;
  showEditor();
  showSchedule();
}

const values = () => Object.fromEntries([...variableFields.querySelectorAll('input')].map(input => [input.name, input.value]));

async function run(form, feedback, pending, action) {
  if (form.getAttribute('aria-busy') === 'true') return;
  form.setAttribute('aria-busy', 'true');
  const controls = [...form.elements].filter(control => !control.disabled);
  controls.forEach(control => { control.disabled = true; });
  feedback.textContent = pending;
  try {
    feedback.textContent = await action();
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    controls.forEach(control => { control.disabled = false; });
    form.removeAttribute('aria-busy');
    if (form === scheduleForm) showTiming();
  }
}

editor.addEventListener('change', showEditor);
picker.addEventListener('change', showSchedule);
timing.addEventListener('change', showTiming);
scheduleForm.addEventListener('input', resetPreview);
templateForm.addEventListener('submit', event => {
  event.preventDefault();
  void run(templateForm, templateFeedback, 'Menyimpan template…', async () => {
    const id = editor.value;
    const saved = await request(id ? `/${id}` : '', id ? 'PUT' : 'POST', {
      name: nameInput.value, body: bodyInput.value,
    });
    await refresh(saved.id, saved.id);
    return 'Template disimpan.';
  });
});

previewButton.addEventListener('click', () => {
  if (!scheduleForm.reportValidity()) return;
  void run(scheduleForm, scheduleFeedback, 'Memuat pratinjau…', async () => {
    const item = picker.value;
    const input = values();
    const result = await request(`/${item}/preview`, 'POST', { values: input });
    if (item !== picker.value || JSON.stringify(input) !== JSON.stringify(values())) return '';
    preview.textContent = result.body;
    preview.hidden = false;
    return 'Pratinjau siap.';
  });
});
scheduleForm.addEventListener('submit', event => {
  event.preventDefault();
  void run(scheduleForm, scheduleFeedback, 'Menjadwalkan pesan…', async () => {
    const time = timing.value === 'scheduled' ? scheduleTime.value : '';
    const scheduledAt = time ? new Date(`${time}+07:00`) : null;
    if (scheduledAt && Number.isNaN(scheduledAt.valueOf())) throw new Error('Tanggal atau jam tidak valid.');
    const id = requestId ??= crypto.randomUUID();
    const result = await request(`/schedule/${id}`, 'PUT', {
      templateId: picker.value,
      applicationId: applicationPicker.value,
      values: values(),
      scheduledAt: scheduledAt?.toISOString(),
    });
    scheduleTime.value = '';
    timing.value = 'now';
    showSchedule();
    resultLink.href = `/admin#job-${result.id}`;
    resultLink.hidden = false;
    return 'Simulasi masuk antrean.';
  });
});

async function loadSimulation() {
  const response = await fetch('/admin/api/applications', { cache: 'no-store' });
  if (response.status === 401) location.assign('/admin/login');
  if (!response.ok) throw new Error('Gagal memuat aplikasi.');
  const { applications } = await response.json();
  applicationPicker.replaceChildren(...applications.map(item => new Option(item.name, item.id)));
  await refresh();
}

void loadSimulation().catch(() => {
  state.textContent = 'Gagal memuat aplikasi atau template. Muat ulang halaman untuk mencoba lagi.';
});
