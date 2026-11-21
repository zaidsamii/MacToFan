'use strict';

const fanRows = document.getElementById('fanRows');
const sensorRows = document.getElementById('sensorRows');
const fanEmpty = document.getElementById('fanEmpty');
const sensorEmpty = document.getElementById('sensorEmpty');
const noticeEl = document.getElementById('notice');

const fanDialog = document.getElementById('fanDialog');
const fanForm = document.getElementById('fanForm');
const dialogFan = document.getElementById('dialogFan');
const modeAuto = document.getElementById('modeAuto');
const modeCustom = document.getElementById('modeCustom');
const rpmInput = document.getElementById('rpmInput');
const rpmSlider = document.getElementById('rpmSlider');
const dialogError = document.getElementById('dialogError');

let latestSnapshot = null;
let editingFanIndex = null;

function renderFans(fans) {
  fanRows.innerHTML = '';
  fanEmpty.hidden = fans.length > 0;
  for (const fan of fans) {
    const tr = document.createElement('tr');
    tr.dataset.index = String(fan.index);
    tr.innerHTML = `
      <td class="cell-name">${fan.name}</td>
      <td>
        <span class="rpm-min">${fan.min}</span> /
        <strong class="rpm-cur">${fan.actual ?? '—'}</strong> /
        <span class="rpm-max">${fan.max}</span>
      </td>
      <td>
        <button type="button" class="ctl-auto">Auto</button>
        <button type="button" class="ctl-custom">Custom</button>
      </td>
    `;
    tr.querySelector('.ctl-auto').addEventListener('click', () => window.smr.setAuto(fan.index));
    tr.querySelector('.ctl-custom').addEventListener('click', () => openFanDialog(fan));
    fanRows.appendChild(tr);
  }
}

function renderSensors(sensors) {
  sensorRows.innerHTML = '';
  sensorEmpty.hidden = sensors.length > 0;
  for (const s of sensors) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${s.name}</td><td>${s.value.toFixed(1)}</td>`;
    sensorRows.appendChild(tr);
  }
}

function openFanDialog(fan) {
  editingFanIndex = fan.index;
  dialogFan.textContent = `${fan.name} (${fan.min} - ${fan.max} RPM)`;
  modeAuto.checked = fan.control.mode === 'auto';
  modeCustom.checked = fan.control.mode !== 'auto';
  rpmInput.min = String(fan.min);
  rpmInput.max = String(fan.max);
  rpmSlider.min = String(fan.min);
  rpmSlider.max = String(fan.max);
  const val = fan.control.rpm ?? fan.actual ?? fan.min;
  rpmInput.value = String(val);
  rpmSlider.value = String(val);
  dialogError.hidden = true;
  fanDialog.showModal();
}

rpmSlider.addEventListener('input', () => { rpmInput.value = rpmSlider.value; });
rpmInput.addEventListener('input', () => { rpmSlider.value = rpmInput.value; });
document.getElementById('dialogCancel').addEventListener('click', () => fanDialog.close());
document.getElementById('btnTitleMinimize').addEventListener('click', () => window.smr.minimize());
document.getElementById('btnTitleClose').addEventListener('click', () => window.smr.closeWindow());

fanForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (editingFanIndex == null) return;
  const res = modeAuto.checked
    ? await window.smr.setAuto(editingFanIndex)
    : await window.smr.setConstant(editingFanIndex, Number(rpmInput.value));
  if (!res || !res.ok) {
    dialogError.textContent = (res && res.error) || 'Failed to apply fan setting';
    dialogError.hidden = false;
    return;
  }
  fanDialog.close();
});

function applySnapshot(snapshot) {
  if (!snapshot) return;
  latestSnapshot = snapshot;
  noticeEl.hidden = !snapshot.notice;
  noticeEl.textContent = snapshot.notice || '';
  renderFans(snapshot.fans || []);
  renderSensors(snapshot.sensors || []);
}

window.smr.onUpdate(applySnapshot);
window.smr.getSnapshot().then(applySnapshot);
