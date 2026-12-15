const status = document.querySelector('#pairing-status');
const description = document.querySelector('#pairing-description');
const action = document.querySelector('#pairing-action');

const stages = [
  {
    status: 'Belum terhubung',
    description: 'Mulai simulasi untuk melihat tahap penyambungan perangkat.',
    action: 'Mulai simulasi pairing',
  },
  {
    status: 'Menunggu pemindaian (simulasi)',
    description: 'Saat uji live, QR dari Baileys akan tampil di tahap ini. Untuk mencoba alurnya sekarang, klik tombol di bawah.',
    action: 'Simulasikan pemindaian QR',
  },
  {
    status: 'Terhubung (simulasi)',
    description: 'Perangkat uji mencapai status terhubung. Kamu bisa memutus koneksi simulasi untuk mengulang alurnya.',
    action: 'Putuskan koneksi simulasi',
  },
];

let stage = 0;
action.addEventListener('click', () => {
  stage = (stage + 1) % stages.length;
  const current = stages[stage];
  status.textContent = current.status;
  description.textContent = current.description;
  action.textContent = current.action;
});
action.disabled = false;
