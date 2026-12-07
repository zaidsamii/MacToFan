'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Self-check: drives the real app against the simulated fan chip, from the
// window down to the engine and back. It records the start time, the memory
// use and one screenshot per error, then closes the app.

// Where the reports go: next to the source while we work, or a writable
// folder of its own when the app is packaged and the program folder is not.
const CHECKS_DIR = process.env.SMCFANREPARE_CHECKS || path.join(__dirname, '..', 'checks');
const LOG_FILE = path.join(CHECKS_DIR, 'selfcheck.log');

function logLine(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  try {
    fs.mkdirSync(CHECKS_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, line, 'utf8');
  } catch {
    // Logging must never break the check itself.
  }
  try {
    process.stdout.write(`[selfcheck] ${message}\n`);
  } catch {
    // The console pipe may be closed; the log file already has the line.
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 8000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(intervalMs);
  }
  throw new Error(lastError ? lastError.message : 'timed out waiting for the expected state');
}

function memoryReport(app) {
  const metrics = app.getAppMetrics();
  let totalKb = 0;
  const processes = [];
  for (const metric of metrics) {
    const kb = metric.memory && metric.memory.workingSetSize ? metric.memory.workingSetSize : 0;
    totalKb += kb;
    processes.push({ pid: metric.pid, type: metric.type, workingSetMb: Math.round((kb / 1024) * 10) / 10 });
  }
  const own = process.memoryUsage();
  return {
    totalWorkingSetMb: Math.round((totalKb / 1024) * 10) / 10,
    processes,
    mainRssMb: Math.round((own.rss / (1024 * 1024)) * 10) / 10,
    mainHeapMb: Math.round((own.heapUsed / (1024 * 1024)) * 10) / 10,
  };
}

function slug(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

async function capture(window, file) {
  const image = await window.webContents.capturePage();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, image.toPNG());
  return file;
}

async function runSelfCheck({ app, window, loaded, engine, shutdown }) {
  fs.mkdirSync(CHECKS_DIR, { recursive: true });

  const startedAtMs = Date.now() - Math.round(process.uptime() * 1000);
  const runStarted = Date.now();
  const steps = [];
  const errors = [];
  const consoleMessages = [];

  try {
    fs.writeFileSync(LOG_FILE, '', 'utf8');
  } catch {
    // ignore
  }
  logLine(`self-check starting (${engine ? engine.mode : 'no engine'})`);

  window.webContents.on('console-message', (...args) => {
    const details = args[1] && typeof args[1] === 'object' ? args[1] : null;
    const level = details ? details.level : args[1];
    const message = details ? details.message : args[2];
    const isError = level === 'error' || level === 3;
    consoleMessages.push({ level: String(level), message: String(message) });
    logLine(`renderer console [${level}] ${message}`);
    if (isError) {
      errors.push({ step: 'renderer-console', message: String(message), screenshot: null });
    }
  });

  window.webContents.on('preload-error', (_event, preloadPath, error) => {
    errors.push({ step: 'preload', message: `${preloadPath}: ${error.message}`, screenshot: null });
    logLine(`preload error: ${error.message}`);
  });

  window.webContents.on('did-fail-load', (_event, code, description, url) => {
    errors.push({ step: 'load', message: `${code} ${description} ${url}`, screenshot: null });
    logLine(`load failed: ${code} ${description} ${url}`);
  });

  window.webContents.on('render-process-gone', (_event, details) => {
    errors.push({ step: 'render-process-gone', message: JSON.stringify(details), screenshot: null });
  });

  async function step(name, fn) {
    const began = Date.now();
    const record = { name, ok: false, ms: 0, detail: null };
    logLine(`BEGIN ${name}`);
    try {
      const result = await Promise.race([
        fn(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('this step took too long')), 30000)),
      ]);
      record.detail = result;
      record.ok = true;
    } catch (err) {
      logLine(`THREW ${name}: ${err.message}`);
      record.error = err.message;
      const file = path.join(CHECKS_DIR, `error-${steps.length + 1}-${slug(name)}.png`);
      try {
        record.screenshot = await Promise.race([
          capture(window, file),
          new Promise((_, reject) => setTimeout(() => reject(new Error('screenshot timed out')), 10000)),
        ]);
      } catch (captureError) {
        record.screenshot = null;
        record.captureError = captureError.message;
      }
      errors.push({ step: name, message: err.message, screenshot: record.screenshot || null });
    }
    record.ms = Date.now() - began;
    steps.push(record);
    logLine(`${record.ok ? 'PASS' : 'FAIL'} ${record.ms} ms ${name}${record.error ? ` -> ${record.error}` : ''}`);
    report.stepsTotal = steps.length;
    report.stepsFailed = steps.filter((item) => !item.ok).length;
    try {
      fs.writeFileSync(
        path.join(CHECKS_DIR, 'selfcheck-progress.json'),
        JSON.stringify(report, null, 2),
        'utf8'
      );
    } catch {
      // Progress output is a convenience only.
    }
    return record;
  }

  function assert(condition, message) {
    if (!condition) throw new Error(message);
  }

  const report = {
    app: 'MacToFan',
    version: app.getVersion(),
    startedAt: new Date(startedAtMs).toISOString(),
    runStartedAt: new Date(runStarted).toISOString(),
    mode: engine ? engine.mode : 'none',
    passed: false,
    steps,
    errors,
    console: consoleMessages,
  };

  if (!engine) {
    report.errors.push({ step: 'engine', message: 'the engine did not start', screenshot: null });
    report.finishedAt = new Date().toISOString();
    report.durationMs = Date.now() - runStarted;
    writeReport(report);
    await shutdown('self-check finished');
    return report;
  }

  const watchdog = setTimeout(() => {
    report.timedOut = true;
    report.finishedAt = new Date().toISOString();
    report.durationMs = Date.now() - runStarted;
    report.stepsTotal = steps.length;
    report.stepsFailed = steps.filter((item) => !item.ok).length;
    report.passed = false;
    errors.push({ step: 'watchdog', message: 'the self-check took too long and was stopped', screenshot: null });
    writeReport(report);
    app.exit(3);
  }, 90000);
  
  const heartbeat = setInterval(() => logLine('still running'), 3000);
  
  // Nothing touches the page before it has finished loading; asking a loading
  // page questions is what stalled the earlier runs.
  try {
    const ok = await Promise.race([
      loaded || Promise.resolve(false),
      new Promise((resolve) => setTimeout(() => resolve(false), 20000)),
    ]);
    logLine(`page load finished: ${ok}`);
  } catch (err) {
    logLine(`page load wait failed: ${err.message}`);
  }
  await sleep(300);

  // 1. The window itself ----------------------------------------------------
  await step('window is loaded and fixed at 740x315', async () => {
    const [width, height] = window.getContentSize();
    // Windows rounds the content size up by a pixel at 200% scaling.
    assert(
      Math.abs(width - 740) <= 2 && Math.abs(height - 315) <= 2,
      `content size is ${width}x${height}, expected 740x315`
    );
    assert(window.isResizable() === false, 'the window can be resized, but it should be fixed');
    const title = await window.webContents.executeJavaScript('document.title');
    assert(
      title === 'MacToFan',
      `window title is "${title}"`
    );
    return { width, height, title, windowReadyMs: Date.now() - startedAtMs };
  });

  await step('the window carries our own icon', async () => {
    const { drawIcon } = require('./icon');
    const { nativeImage } = require('electron');
    const png = drawIcon(32);
    assert(png.slice(0, 8).toString('hex') === '89504e470d0a1a0a', 'the icon is not a PNG');
    const image = nativeImage.createFromBuffer(png);
    assert(!image.isEmpty(), 'the icon could not be read back');
    const { width, height } = image.getSize();
    assert(width === 32 && height === 32, `the icon is ${width}x${height}`);
    return { width, height, bytes: png.length };
  });

  // 2. First readings -------------------------------------------------------
  await step('engine reports two fans and the sensor list', async () => {
    const snapshot = await waitFor(() => {
      const current = engine.snapshot();
      return current.fans.length > 0 && current.sensors.length > 0 ? current : null;
    }, 10000);
    assert(snapshot.fans.length === 2, `found ${snapshot.fans.length} fans, expected 2`);
    for (const fan of snapshot.fans) {
      assert(fan.min > 0 && fan.max > fan.min, `${fan.name} has no usable range`);
    }
    assert(snapshot.sensors.length >= 10, `only ${snapshot.sensors.length} sensors answered`);
    return {
      fans: snapshot.fans.map((fan) => `${fan.name} ${fan.min}-${fan.actual}-${fan.max}`),
      sensors: snapshot.sensors.length,
      firstSnapshotMs: Date.now() - startedAtMs,
    };
  });

  // 3. The fan table is on screen ------------------------------------------
  await step('the fan table shows both fans with RPM and Auto', async () => {
    const dom = await waitFor(async () => {
      const state = await window.webContents.executeJavaScript(`(() => ({
        fanRows: document.querySelectorAll('#fanRows tr').length,
        sensorRows: document.querySelectorAll('#sensorRows tr').length,
        names: [...document.querySelectorAll('#fanRows .cell-name')].map((cell) => cell.textContent.trim()),
        rpm: [...document.querySelectorAll('#fanRows tr')].map((row) => {
          const part = (name) => {
            const cell = row.querySelector(name);
            return cell ? cell.textContent.replace(/[^0-9]/g, '') : '';
          };
          return { min: part('.rpm-min'), current: part('.rpm-cur'), max: part('.rpm-max') };
        }),
        autoButtons: document.querySelectorAll('#fanRows .ctl-auto').length,
      }))()`);
      return state.fanRows === 2 && state.sensorRows > 0 ? state : null;
    }, 10000);
    assert(dom.names.join(',') === 'Fan 1,Fan 2', `fan names are ${dom.names.join(',')}`);
    assert(dom.autoButtons === 2, `found ${dom.autoButtons} Auto buttons`);
    for (const [position, row] of dom.rpm.entries()) {
      assert(
        row.min !== '' && row.current !== '' && row.max !== '',
        `fan ${position + 1} is missing one of its three RPM figures`
      );
      const [min, current, max] = [Number(row.min), Number(row.current), Number(row.max)];
      assert(min > 0 && max > min, `fan ${position + 1} shows the range ${min}-${max}`);
      assert(
        current >= min && current <= max,
        `fan ${position + 1} shows ${current} RPM, outside its own range ${min}-${max}`
      );
    }
    return { names: dom.names, rpm: dom.rpm, sensors: dom.sensorRows };
  });

  await step('renderer adapts DOM rows and layout for 0, 1, 2, 3, and 4 fans and 6 to 60 sensors', async () => {
    const result = await window.webContents.executeJavaScript(`(() => {
      const saved = lastSnapshot;
      const cases = [
        { fans: 0, sensors: 8 },
        { fans: 1, sensors: 6 },
        { fans: 2, sensors: 11 },
        { fans: 3, sensors: 30 },
        { fans: 4, sensors: 60 },
      ];
      const out = [];
      for (const c of cases) {
        const fans = Array.from({ length: c.fans }, (_, i) => ({
          index: i,
          name: 'Fan ' + (i + 1),
          min: 2000,
          max: 6000,
          actual: 2400,
          target: 2400,
          writable: true,
          control: { mode: 'auto', rpm: null, sensor: null, start: null, maxTemp: null },
        }));
        const sensors = Array.from({ length: c.sensors }, (_, i) => ({
          key: 'T' + i,
          name: i === 0 ? 'CPU Proximity' : 'T' + i,
          value: 40 + (i % 20),
        }));
        render({ mode: 'simulator', ready: true, fans, sensors, notice: null });
        const fanRows = document.querySelectorAll('#fanRows tr').length;
        const sensorRows = document.querySelectorAll('#sensorRows tr').length;
        const fanGridHidden = document.querySelector('.fan-grid').hidden;
        const fanEmptyText = document.getElementById('fanEmpty').textContent;
        const paneFans = document.querySelector('.pane-fans');
        const paneSensors = document.querySelector('.pane-sensors');
        out.push({
          expected: c,
          fanRows,
          sensorRows,
          fanGridHidden,
          fanEmptyText,
          fansOverflowX: paneFans.scrollWidth > paneFans.clientWidth + 2,
          sensorsOverflowX: paneSensors.scrollWidth > paneSensors.clientWidth + 2,
        });
      }
      render(saved);
      return out;
    })()`);

    for (const item of result) {
      assert(item.fanRows === item.expected.fans, `expected ${item.expected.fans} fan rows, got ${item.fanRows}`);
      assert(item.sensorRows === item.expected.sensors, `expected ${item.expected.sensors} sensor rows, got ${item.sensorRows}`);
      if (item.expected.fans === 0) {
        assert(item.fanGridHidden === true, 'fan table should be hidden when 0 fans');
        assert(item.fanEmptyText.includes('No controllable fans detected'), `unexpected empty text: ${item.fanEmptyText}`);
      } else {
        assert(item.fanGridHidden === false, 'fan table should be visible when fans > 0');
      }
      assert(!item.fansOverflowX, `fan pane overflowed horizontally for ${item.expected.fans} fans`);
      assert(!item.sensorsOverflowX, `sensor pane overflowed horizontally for ${item.expected.sensors} sensors`);
    }
  });

  // 4. The dialog itself ----------------------------------------------------
  await step('the fan dialog offers automatic, constant and sensor control', async () => {
    const dom = await window.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('#fanRows tr[data-index="0"] .ctl-custom');
      if (!button) throw new Error('the Custom button is missing');
      button.click();
      return {
        open: document.getElementById('fanDialog').open,
        modes: [...document.querySelectorAll('input[name="fanMode"]')].map((input) => input.value),
        kinds: [...document.querySelectorAll('input[name="customKind"]')].map((input) => input.value),
        pickerOptions: document.querySelectorAll('#sensorList .picker-option').length,
        pickerIcons: document.querySelectorAll('#sensorList .sensor-icon').length,
        tableIcons: document.querySelectorAll('#sensorRows .sensor-icon').length,
        title: document.querySelector('#fanDialog h2').textContent,
        box: (() => {
          const rect = document.getElementById('fanDialog').getBoundingClientRect();
          return { width: Math.round(rect.width), height: Math.round(rect.height) };
        })(),
        viewport: { width: innerWidth, height: innerHeight },
        scrollHeight: document.getElementById('fanDialog').scrollHeight,
        clientHeight: document.getElementById('fanDialog').clientHeight,
        parts: Object.fromEntries(
          ['.dialog-head', '.dialog-columns', '.choice-group', '.custom-block', '.dialog-buttons']
            .map((selector) => {
              const node = document.querySelector(selector);
              return [selector, node ? Math.round(node.getBoundingClientRect().height) : -1];
            })
        ),
      };
    })()`);
    assert(dom.open, 'the dialog did not open');
    assert(dom.modes.join(',') === 'auto,custom', `the mode choices are ${dom.modes.join(',')}`);
    assert(dom.kinds.join(',') === 'constant,sensor', `the custom choices are ${dom.kinds.join(',')}`);
    assert(dom.pickerOptions >= 10, `the sensor list has ${dom.pickerOptions} entries`);
    assert(dom.pickerIcons === dom.pickerOptions, 'a sensor in the list has no icon');
    assert(dom.tableIcons >= 10, `the sensor table shows ${dom.tableIcons} icons`);
    assert(dom.title === 'Fan control', `the dialog title is "${dom.title}"`);
    assert(
      dom.box.height <= dom.viewport.height && dom.box.width <= dom.viewport.width,
      `the dialog is ${dom.box.width}x${dom.box.height} in a ${dom.viewport.width}x${dom.viewport.height} window`
    );
    assert(
      dom.scrollHeight <= dom.clientHeight + 1,
      `the dialog content is ${dom.scrollHeight} px tall inside ${dom.clientHeight} px, so it is cut off (${JSON.stringify(dom.parts)})`
    );
    await window.webContents.executeJavaScript('document.getElementById("fanDialog").close()');
    return dom;
  });

  // 5. Constant speed through the real dialog -------------------------------
  await step('the fan dialog sets a constant speed and the chip receives it', async () => {
    await window.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('#fanRows tr[data-index="0"] .ctl-custom');
      if (!button) throw new Error('the Custom button is missing');
      button.click();
      const custom = document.getElementById('modeCustom');
      custom.checked = true;
      custom.dispatchEvent(new Event('change', { bubbles: true }));
      const constant = document.getElementById('kindConstant');
      constant.checked = true;
      constant.dispatchEvent(new Event('change', { bubbles: true }));
      const input = document.getElementById('rpmInput');
      input.value = '3000';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('fanForm').requestSubmit();
      return true;
    })()`);

    const snapshot = await waitFor(async () => {
      const dialogOpen = await window.webContents.executeJavaScript('document.getElementById("fanDialog").open');
      if (dialogOpen) return null;
      const current = engine.snapshot();
      const fan = current.fans.find((item) => item.index === 0);
      return fan && fan.control.mode === 'constant' && fan.control.rpm === 3000 ? current : null;
    }, 8000);

    const closed = await window.webContents.executeJavaScript('document.getElementById("fanDialog").open');
    assert(closed === false, 'the dialog stayed open after a successful write');
    const fan = snapshot.fans.find((item) => item.index === 0);
    assert(fan.target === 3000, `the chip target is ${fan.target}, expected 3000`);
    const written = await engine.link.read(['F0Tg']);
    assert(written.F0Tg && written.F0Tg.ok, 'the chip did not answer the read-back');
    return { mode: fan.control.mode, rpm: fan.control.rpm, target: fan.target };
  });

  // 6. Sensor control through the real dialog -------------------------------
  await step('the fan dialog sets a sensor curve from the icon list', async () => {
    await window.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('#fanRows tr[data-index="0"] .ctl-custom');
      button.click();
      const custom = document.getElementById('modeCustom');
      custom.checked = true;
      custom.dispatchEvent(new Event('change', { bubbles: true }));
      const sensor = document.getElementById('kindSensor');
      sensor.checked = true;
      sensor.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('sensorButton').click();
      const option = document.querySelector('#sensorList [data-key="TC0C"]');
      if (!option) throw new Error('TC0C is not in the sensor list');
      option.click();
      const start = document.getElementById('startTemp');
      start.value = '50';
      start.dispatchEvent(new Event('input', { bubbles: true }));
      const max = document.getElementById('maxTemp');
      max.value = '85';
      max.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('fanForm').requestSubmit();
      return true;
    })()`);

    const snapshot = await waitFor(() => {
      const current = engine.snapshot();
      const fan = current.fans.find((item) => item.index === 0);
      return fan && fan.control.mode === 'sensor' ? current : null;
    }, 8000);
    const fan = snapshot.fans.find((item) => item.index === 0);
    assert(fan.control.sensor === 'TC0C', `the sensor is ${fan.control.sensor}, expected TC0C`);
    assert(fan.control.start === 50 && fan.control.maxTemp === 85, 'the curve temperatures were not stored');
    assert(fan.target >= fan.min && fan.target <= fan.max, `the target ${fan.target} is outside ${fan.min}-${fan.max}`);

    const label = await window.webContents.executeJavaScript(
      `document.querySelector('#fanRows tr[data-index="0"] .ctl-custom').textContent`
    );
    assert(/^Based on /.test(label), `the table button reads "${label}"`);
    return { sensor: fan.control.sensor, target: fan.target, label };
  });

  // 7. The sensor list itself ----------------------------------------------
  await step('the sensor list opens fully inside the dialog', async () => {
    const state = await window.webContents.executeJavaScript(`(() => {
      document.querySelector('#fanRows tr[data-index="0"] .ctl-custom').click();
      const custom = document.getElementById('modeCustom');
      custom.checked = true;
      custom.dispatchEvent(new Event('change', { bubbles: true }));
      const sensor = document.getElementById('kindSensor');
      sensor.checked = true;
      sensor.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('sensorButton').click();
      const list = document.getElementById('sensorList');
      const dialog = document.getElementById('fanDialog');
      const listRect = list.getBoundingClientRect();
      const dialogRect = dialog.getBoundingClientRect();
      return {
        open: !list.hidden,
        options: list.querySelectorAll('.picker-option').length,
        listTop: Math.round(listRect.top),
        listBottom: Math.round(listRect.bottom),
        dialogTop: Math.round(dialogRect.top),
        dialogBottom: Math.round(dialogRect.bottom),
        scrollable: list.scrollHeight > list.clientHeight + 1,
        overflow: getComputedStyle(dialog).overflow,
      };
    })()`);
    assert(state.open, 'the sensor list did not open');
    assert(state.options >= 10, `the list shows ${state.options} sensors`);
    assert(
      state.listTop >= state.dialogTop && state.listBottom <= state.dialogBottom,
      `the list runs from ${state.listTop} to ${state.listBottom}, but the dialog ends at ${state.dialogBottom} (${state.overflow})`
    );
    await window.webContents.executeJavaScript(`(() => {
      document.getElementById('sensorButton').click();
      document.getElementById('dialogCancel').click();
      return true;
    })()`);
    return state;
  });

  // 8. The dialog refuses a curve it cannot use -----------------------------
  await step('the dialog refuses a curve whose temperatures are reversed', async () => {
    const before = engine.snapshot().fans.find((item) => item.index === 0).control;
    const state = await window.webContents.executeJavaScript(`(() => {
      document.querySelector('#fanRows tr[data-index="0"] .ctl-custom').click();
      const custom = document.getElementById('modeCustom');
      custom.checked = true;
      custom.dispatchEvent(new Event('change', { bubbles: true }));
      const sensor = document.getElementById('kindSensor');
      sensor.checked = true;
      sensor.dispatchEvent(new Event('change', { bubbles: true }));
      const start = document.getElementById('startTemp');
      start.value = '90';
      start.dispatchEvent(new Event('input', { bubbles: true }));
      const max = document.getElementById('maxTemp');
      max.value = '60';
      max.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('fanForm').requestSubmit();
      return {
        open: document.getElementById('fanDialog').open,
        error: document.getElementById('dialogError').hidden ? '' : document.getElementById('dialogError').textContent,
        box: (() => {
          const rect = document.getElementById('fanDialog').getBoundingClientRect();
          return { width: Math.round(rect.width), height: Math.round(rect.height) };
        })(),
        viewport: { width: innerWidth, height: innerHeight },
        scrollHeight: document.getElementById('fanDialog').scrollHeight,
        clientHeight: document.getElementById('fanDialog').clientHeight,
        parts: Object.fromEntries(
          ['#customFields', '.segmented', '#sensorFields', '#sensorPicker', '.temp-row', '#curvePreview', '.dialog-head', '.dialog-buttons']
            .map((selector) => {
              const node = document.querySelector(selector);
              return [selector, node ? Math.round(node.getBoundingClientRect().height) : -1];
            })
        ),
      };
    })()`);
    assert(state.open, 'the dialog closed even though the temperatures were wrong');
    assert(/above the start/.test(state.error), `the message reads "${state.error}"`);
    assert(
      state.box.height <= state.viewport.height,
      `the dialog is ${state.box.height} px tall but the window is ${state.viewport.height} px`
    );
    assert(
      state.scrollHeight <= state.clientHeight + 1,
      `the sensor form is ${state.scrollHeight} px tall inside ${state.clientHeight} px, so it is cut off (${JSON.stringify(state.parts)})`
    );
    const after = engine.snapshot().fans.find((item) => item.index === 0).control;
    assert(after.mode === before.mode && after.sensor === before.sensor, 'the fan was changed anyway');
    await window.webContents.executeJavaScript('document.getElementById("dialogCancel").click()');
    return state;
  });

  // 8. Automatic through the dialog -----------------------------------------
  await step('Automatic in the dialog gives the fan back to the firmware', async () => {
    await window.webContents.executeJavaScript(`(() => {
      document.querySelector('#fanRows tr[data-index="0"] .ctl-custom').click();
      const auto = document.getElementById('modeAuto');
      auto.checked = true;
      auto.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('fanForm').requestSubmit();
      return true;
    })()`);
    const snapshot = await waitFor(() => {
      const current = engine.snapshot();
      const fan = current.fans.find((item) => item.index === 0);
      return fan && fan.control.mode === 'auto' ? current : null;
    }, 8000);
    const fan = snapshot.fans.find((item) => item.index === 0);
    assert(engine.link.fans[0].auto === true, 'the chip was not told to take the fan back');
    assert(fan.target <= fan.max, `the chip target ${fan.target} is above the maximum ${fan.max}`);
    return { mode: fan.control.mode, target: fan.target };
  });

  // 9. Presets --------------------------------------------------------------
  await step('the preset list offers Automatic and Full blast', async () => {
    const state = await window.webContents.executeJavaScript(`(() => {
      const select = document.getElementById('presetSelect');
      return {
        options: [...select.options].map((option) => option.textContent),
        value: select.value,
        gear: !!document.getElementById('btnGear'),
      };
    })()`);
    assert(state.options.includes('Default Mac'), `the list is ${state.options.join(', ')}`);
    assert(state.options.includes('Automatic'), `the list is ${state.options.join(', ')}`);
    assert(state.options.includes('Full blast'), `the list is ${state.options.join(', ')}`);
    assert(state.gear, 'the preset actions button is missing');
    return state;
  });

  await step('Full blast puts both fans at their highest speed', async () => {
    await window.webContents.executeJavaScript(`(() => {
      const select = document.getElementById('presetSelect');
      select.value = 'full';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    const snapshot = await waitFor(() => {
      const current = engine.snapshot();
      const done = current.fans.every(
        (fan) => fan.control.mode === 'constant' && fan.control.rpm === fan.max - 25
      );
      return done ? current : null;
    }, 8000);
    const value = await window.webContents.executeJavaScript(
      `document.getElementById('presetSelect').value`
    );
    assert(value === 'full', `the preset list shows "${value}"`);
    assert(engine.link.fans.every((fan) => fan.auto === false), 'Full blast reverted a fan to Auto');
    assert(engine.forceMask === 0b11, `the force mask is ${engine.forceMask}, expected both fans held`);
    return { fans: snapshot.fans.map((fan) => `${fan.name} ${fan.control.rpm}/${fan.max}`) };
  });

  await step('a changed fan setting shows Custom*', async () => {
    await window.webContents.executeJavaScript(`(() => {
      document.querySelector('#fanRows tr[data-index="0"] .ctl-custom').click();
      const custom = document.getElementById('modeCustom');
      custom.checked = true;
      custom.dispatchEvent(new Event('change', { bubbles: true }));
      const constant = document.getElementById('kindConstant');
      constant.checked = true;
      constant.dispatchEvent(new Event('change', { bubbles: true }));
      const input = document.getElementById('rpmInput');
      input.value = '3000';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('fanForm').requestSubmit();
      return true;
    })()`);
    const value = await waitFor(async () => {
      const current = await window.webContents.executeJavaScript(
        `document.getElementById('presetSelect').value`
      );
      return current === 'custom' ? current : null;
    }, 8000);
    assert(value === 'custom', `the list shows "${value}"`);
    return { value };
  });

  await step('switching to Full blast and back to Custom* restores custom speeds', async () => {
    await window.webContents.executeJavaScript(`(() => {
      const select = document.getElementById('presetSelect');
      select.value = 'full';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await waitFor(async () => {
      const val = await window.webContents.executeJavaScript(`document.getElementById('presetSelect').value`);
      return val === 'full' ? val : null;
    }, 4000);

    await window.webContents.executeJavaScript(`(() => {
      const select = document.getElementById('presetSelect');
      select.value = 'custom';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    const restored = await waitFor(async () => {
      const val = await window.webContents.executeJavaScript(`document.getElementById('presetSelect').value`);
      return val === 'custom' ? val : null;
    }, 4000);
    assert(engine.link.fans[0].constant === 3000, `fan 0 did not restore to 3000 RPM (${engine.link.fans[0].constant})`);
    return { restored, fan0: engine.link.fans[0].constant };
  });

  await step('Save as stores the current fans under a name', async () => {
    await window.webContents.executeJavaScript(`(() => {
      document.getElementById('btnGear').click();
      document.querySelector('#gearMenu [data-action="save-as"]').click();
      const input = document.getElementById('nameInput');
      input.value = 'Check preset';
      document.getElementById('nameForm').requestSubmit();
      return true;
    })()`);
    const state = await waitFor(async () => {
      const dom = await window.webContents.executeJavaScript(`(() => ({
        options: [...document.getElementById('presetSelect').options].map((option) => option.textContent),
        value: document.getElementById('presetSelect').value,
      }))()`);
      return dom.options.includes('Check preset') ? dom : null;
    }, 8000);
    assert(state.value !== 'custom', 'the new preset is not the active one');
    const file = path.join(app.getPath('userData'), 'settings.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert(
      Array.isArray(saved.presets) && saved.presets.some((preset) => preset.name === 'Check preset'),
      'the preset was not written to the settings file'
    );
    return { options: state.options, file };
  });

  await step('switching presets applies them straight away', async () => {
    await window.webContents.executeJavaScript(`(() => {
      const select = document.getElementById('presetSelect');
      select.value = 'auto';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await waitFor(() => {
      const current = engine.snapshot();
      return current.fans.every((fan) => fan.control.mode === 'auto') ? current : null;
    }, 8000);

    await window.webContents.executeJavaScript(`(() => {
      const select = document.getElementById('presetSelect');
      const option = [...select.options].find((item) => item.textContent === 'Check preset');
      if (!option) throw new Error('the saved preset is not in the list');
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    const snapshot = await waitFor(() => {
      const current = engine.snapshot();
      const fan = current.fans.find((item) => item.index === 0);
      return fan && fan.control.mode === 'constant' && fan.control.rpm === 3000 ? current : null;
    }, 8000);
    return { fan: snapshot.fans.find((item) => item.index === 0).control };
  });

  await step('Discard changes returns to the active preset', async () => {
    await window.webContents.executeJavaScript(`(() => {
      document.querySelector('#fanRows tr[data-index="0"] .ctl-custom').click();
      const custom = document.getElementById('modeCustom');
      custom.checked = true;
      custom.dispatchEvent(new Event('change', { bubbles: true }));
      const constant = document.getElementById('kindConstant');
      constant.checked = true;
      constant.dispatchEvent(new Event('change', { bubbles: true }));
      const input = document.getElementById('rpmInput');
      input.value = '4000';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('fanForm').requestSubmit();
      return true;
    })()`);
    await waitFor(async () => {
      const value = await window.webContents.executeJavaScript(
        `document.getElementById('presetSelect').value`
      );
      return value === 'custom' ? value : null;
    }, 8000);

    await window.webContents.executeJavaScript(`(() => {
      document.getElementById('btnGear').click();
      document.querySelector('#gearMenu [data-action="discard"]').click();
      return true;
    })()`);
    const snapshot = await waitFor(() => {
      const current = engine.snapshot();
      const fan = current.fans.find((item) => item.index === 0);
      return fan && fan.control.mode === 'constant' && fan.control.rpm === 3000 ? current : null;
    }, 8000);
    const value = await window.webContents.executeJavaScript(
      `document.getElementById('presetSelect').value`
    );
    assert(value !== 'custom', 'the window still shows Custom* after discarding');
    return { fan: snapshot.fans.find((item) => item.index === 0).control, value };
  });

  await step('Delete removes a preset you made', async () => {
    await window.webContents.executeJavaScript(`(() => {
      document.getElementById('btnGear').click();
      document.querySelector('#gearMenu [data-action="delete"]').click();
      document.getElementById('confirmOk').click();
      return true;
    })()`);
    const state = await waitFor(async () => {
      const dom = await window.webContents.executeJavaScript(`(() => ({
        options: [...document.getElementById('presetSelect').options].map((option) => option.textContent),
        value: document.getElementById('presetSelect').value,
      }))()`);
      return dom.options.includes('Check preset') ? null : dom;
    }, 8000);
    assert(state.value === 'auto', `the active preset is "${state.value}"`);
    const snapshot = engine.snapshot();
    assert(
      snapshot.fans.every((fan) => fan.control.mode === 'auto'),
      'the fans were left on the deleted preset'
    );
    return state;
  });

  // 5. Auto from the table --------------------------------------------------
  await step('Auto in the table gives the fan back to the firmware', async () => {
    await window.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('#fanRows tr[data-index="0"] .ctl-auto');
      if (!button) throw new Error('the Auto button is missing');
      button.click();
      return true;
    })()`);

    const snapshot = await waitFor(() => {
      const current = engine.snapshot();
      const fan = current.fans.find((item) => item.index === 0);
      return fan && fan.control.mode === 'auto' ? current : null;
    }, 8000);
    const fan = snapshot.fans.find((item) => item.index === 0);
    // Writing the maximum is what hands a fan back: the chip then owns the
    // target again, so its value is no longer ours to predict.
    assert(engine.link.fans[0].auto === true, 'the chip was not told to take the fan back');
    assert((engine.forceMask & 0b01) === 0, `the force mask ${engine.forceMask} still holds fan 0`);
    assert(fan.target <= fan.max, `the chip target ${fan.target} is above the maximum ${fan.max}`);
    return { mode: fan.control.mode, target: fan.target, max: fan.max };
  });

  // 6. Safety: the app never writes outside the fan range -------------------
  await step('a speed below the minimum is clamped up to the minimum', async () => {
    const result = await engine.setConstant(1, 10);
    assert(result.ok, `the write was refused: ${result.error}`);
    const fan = engine.snapshot().fans.find((item) => item.index === 1);
    assert(fan.target === fan.min, `the target is ${fan.target}, expected the minimum ${fan.min}`);
    assert(result.clamped === true, 'the result did not report the clamp');
    await engine.setAuto(1);
    return { requested: 10, written: fan.target, min: fan.min };
  });

  await step('a speed above the maximum is clamped down to the maximum', async () => {
    const before = engine.snapshot().fans.find((item) => item.index === 1);
    const result = await engine.setConstant(1, 99999);
    assert(result.ok, `the write was refused: ${result.error}`);
    assert(result.clamped === true, 'the result did not report the clamp');
    assert(result.rpm === before.max - 25, `the clamped speed is ${result.rpm}, expected ${before.max - 25}`);
    const chip = engine.link.fans[1];
    assert(chip.auto === false, 'clamped full speed inadvertently triggered Auto');
    assert(chip.target <= before.max, `the chip holds ${chip.target}, above the maximum ${before.max}`);
    await engine.setAuto(1);
    return { requested: 99999, written: result.rpm, max: before.max };
  });

  // 7. Sensor mode and the unreadable-sensor rule ---------------------------
  await step('sensor mode follows the temperature curve', async () => {
    const sensorKey = engine.snapshot().sensors.find((sensor) => sensor.key === 'TC0C') ? 'TC0C' : 'cpu-average';
    const result = await engine.setSensorMode(0, sensorKey, 50, 85);
    assert(result.ok, `sensor mode was refused: ${result.error}`);
    const fan = engine.snapshot().fans.find((item) => item.index === 0);
    assert(fan.control.mode === 'sensor', `the mode is ${fan.control.mode}`);
    assert(fan.target >= fan.min && fan.target <= fan.max, `the target ${fan.target} is outside ${fan.min}-${fan.max}`);
    return { sensorKey, target: fan.target, range: `${fan.min}-${fan.max}` };
  });

  await step('a sensor that stops answering puts its fan back on Auto', async () => {
    for (const key of ['TC0C', 'TC1C', 'TC2C', 'TC3C']) engine.link.setUnreadable(key, true);
    const snapshot = await waitFor(() => {
      const current = engine.snapshot();
      const fan = current.fans.find((item) => item.index === 0);
      return fan && fan.control.mode === 'auto' ? current : null;
    }, 8000);
    for (const key of ['TC0C', 'TC1C', 'TC2C', 'TC3C']) engine.link.setUnreadable(key, false);
    const fan = snapshot.fans.find((item) => item.index === 0);
    assert(engine.link.fans[0].auto === true, 'the fan was not actually handed back to the chip');
    assert(fan.target <= fan.max, `the chip target ${fan.target} is above the maximum ${fan.max}`);
    return { mode: fan.control.mode, target: fan.target, max: fan.max, note: fan.control.note };
  });

  // 8. High temperature and stale readings ----------------------------------
  await step('a very hot chip puts every fan at full speed and refuses changes', async () => {
    for (const key of ['TC0C', 'TC1C', 'TC2C', 'TC3C']) engine.link.setSensor(key, 96);
    const hot = await waitFor(() => {
      const current = engine.snapshot();
      const fast = current.fans.every((fan) => fan.target >= fan.max - 30);
      return current.hot && fast ? current : null;
    }, 12000);
    assert(hot.notice && hot.notice.includes('very hot'), 'no warning was shown for the hot chip');

    const refused = await engine.setConstant(0, 3000);
    assert(!refused.ok, 'a new speed was accepted while the chip was hot');

    for (const key of ['TC0C', 'TC1C', 'TC2C', 'TC3C']) engine.link.setSensor(key, 60);
    const cool = await waitFor(() => {
      const current = engine.snapshot();
      const back = engine.link.fans.every((fan) => fan.auto === true);
      return !current.hot && back ? current : null;
    }, 12000);
    for (const key of ['TC0C', 'TC1C', 'TC2C', 'TC3C']) engine.link.setSensor(key, null);
    assert(
      engine.link.fans.every((fan) => fan.auto === true),
      'a fan was not handed back to the chip after cooling down'
    );
    return {
      hotTargets: hot.fans.map((fan) => `${fan.target}/${fan.max}`),
      coolModes: cool.fans.map((fan) => fan.control.mode),
    };
  });

  await step('a fan write is refused when the last reading is stale', async () => {
    const saved = engine.lastGoodPollAt;
    engine.lastGoodPollAt = Date.now() - 60000;
    const result = await engine.setConstant(0, 3000);
    engine.lastGoodPollAt = saved;
    assert(!result.ok, 'the write was accepted with an old reading');
    assert(/too old/.test(result.error || ''), `the refusal says "${result.error}"`);
    return { error: result.error };
  });

  await step('safety decisions are written to the local log', async () => {
    const file = path.join(CHECKS_DIR, 'safety.log');
    assert(fs.existsSync(file), 'the safety log file is missing');
    const text = fs.readFileSync(file, 'utf8');
    assert(text.includes('hot-start'), 'the heat warning is not in the safety log');
    assert(text.includes('hot-end'), 'the end of the heat warning is not in the safety log');
    assert(text.includes('write-refused'), 'the refused write is not in the safety log');
    const lines = text.trim().split(/\r?\n/).filter(Boolean);
    assert(lines.length >= 3, `the safety log has ${lines.length} lines`);
    return { file, lines: lines.length, last: lines[lines.length - 1] };
  });

  // 9. Losing the chip altogether ------------------------------------------
  await step('losing the chip switches the app to monitoring only and back', async () => {
    engine.link.setAllReadsFailing(true);
    const degraded = await waitFor(() => (engine.mode === 'monitor' ? engine.snapshot() : null), 12000);
    assert(degraded.notice && degraded.notice.length > 0, 'no notice was shown while monitoring only');
    assert(degraded.fans.every((fan) => fan.control.mode === 'auto'), 'a fan was left in a custom mode');

    engine.link.setAllReadsFailing(false);
    const recovered = await waitFor(() => (engine.mode !== 'monitor' ? engine.snapshot() : null), 12000);
    assert(recovered.mode === 'simulator', `the mode came back as ${recovered.mode}`);
    return { degradedMode: degraded.mode, recoveredMode: recovered.mode };
  });

  // 10. Settings, units, About and tray ------------------------------------
  await step('Settings dialog holds moved options and Preferences is removed', async () => {
    const hasPrefsButton = await window.webContents.executeJavaScript(
      `document.getElementById('btnPreferences') !== null`
    );
    assert(hasPrefsButton === false, 'the Preferences button is still present');

    const disabled = await window.webContents.executeJavaScript(
      `document.getElementById('btnSettings').disabled`
    );
    assert(disabled === false, 'the Settings button is still disabled');

    const dialogInfo = await window.webContents.executeJavaScript(`(() => {
      document.getElementById('btnSettings').click();
      const dialog = document.getElementById('settingsDialog');
      const ids = ['optStartWithWindows', 'optMinimizeToTray', 'optFahrenheit', 'optPrecise'];
      const present = ids.filter((id) => dialog.querySelector('#' + id) !== null);
      document.getElementById('optFahrenheit').click();
      document.getElementById('optPrecise').click();
      return { open: dialog.open, present };
    })()`);
    assert(dialogInfo.open === true, 'Settings dialog did not open');
    assert(
      dialogInfo.present.length === 4,
      `Settings dialog missing options: ${dialogInfo.present.join(', ')}`
    );

    const mainState = await waitFor(async () => {
      const state = await window.webContents.executeJavaScript(`(() => ({
        header: document.getElementById('sensorValueHeader').textContent,
        first: document.querySelector('#sensorRows .cell-value')?.textContent || '',
      }))()`);
      return state.header.includes('°F') && /\d+\.\d\s*°F/.test(state.first) ? state : null;
    }, 8000);

    await window.webContents.executeJavaScript(`(() => {
      document.getElementById('optFahrenheit').click();
      document.getElementById('optPrecise').click();
      document.getElementById('settingsClose').click();
      return true;
    })()`);
    await waitFor(async () => {
      const isOpen = await window.webContents.executeJavaScript(
        `document.getElementById('settingsDialog').open`
      );
      return !isOpen ? true : null;
    }, 4000);
    return mainState;
  });

  await step('About dialog shows our own identity and safety note', async () => {
    const about = await window.webContents.executeJavaScript(`(() => {
      document.getElementById('btnAbout').click();
      const dialog = document.getElementById('aboutDialog');
      const text = dialog.textContent;
      dialog.close();
      return { open: dialog.open, text };
    })()`);
    assert(about.text.includes('MacToFan'), 'About is missing the app name');
    assert(about.text.includes('Independent learning project'), 'About is missing learning project note');
    assert(about.text.includes('restored to Auto on exit'), 'About is missing the safety note');
    return { ok: true };
  });

  await step('minimize to tray hides the window and keeps the engine alive', async () => {
    await window.webContents.executeJavaScript(`window.smr.updateSettings({ tray: { minimizeToTray: true } })`);
    await window.webContents.executeJavaScript(`document.getElementById('btnMinimize').click(); true`);
    await waitFor(() => (!window.isVisible() ? true : null), 4000);
    window.show();
    await waitFor(() => (window.isVisible() ? true : null), 4000);

    // The real close button must hide the window, not destroy it.
    window.close();
    await waitFor(() => (!window.isDestroyed() && !window.isVisible() ? true : null), 4000);
    assert(!window.isDestroyed(), 'closing the window destroyed it instead of hiding it');
    window.show();
    await waitFor(() => (window.isVisible() ? true : null), 4000);
    await window.webContents.executeJavaScript(`window.smr.updateSettings({ tray: { minimizeToTray: false } })`);
    return { hiddenAndRestored: true };
  });

  // 11. Nothing left behind -------------------------------------------------
  await step('every fan is back on Auto when the checks are done', async () => {
    await engine.restoreAllAuto();
    const snapshot = engine.snapshot();
    for (const fan of snapshot.fans) {
      assert(fan.control.mode === 'auto', `${fan.name} is still in ${fan.control.mode} mode`);
    }
    for (const chipFan of engine.link.fans) {
      assert(chipFan.auto === true, `the chip still holds fan ${chipFan.index} at ${chipFan.constant} RPM`);
    }
    return snapshot.fans.map((fan) => `${fan.name}: auto, target ${fan.target}`);
  });

  await step('the window is still responsive and readable', async () => {
    const dom = await window.webContents.executeJavaScript(`(() => ({
      rows: document.querySelectorAll('#fanRows tr').length,
      sensors: document.querySelectorAll('#sensorRows tr').length,
      noticeHidden: document.getElementById('notice').hidden,
    }))()`);
    assert(dom.rows === 2, `the fan table lost its rows (${dom.rows})`);
    assert(dom.sensors >= 10, `the sensor table shows ${dom.sensors} rows`);
    return dom;
  });

  // Wrap up -----------------------------------------------------------------
  clearTimeout(watchdog);
  clearInterval(heartbeat);
  report.memory = memoryReport(app);
  report.finishedAt = new Date().toISOString();
  report.durationMs = Date.now() - runStarted;
  report.stepsTotal = steps.length;
  report.stepsFailed = steps.filter((item) => !item.ok).length;
  report.passed = report.stepsFailed === 0 && errors.length === 0;

  const finalShot = path.join(CHECKS_DIR, 'final-window.png');
  try {
    report.finalScreenshot = await capture(window, finalShot);
  } catch (err) {
    report.finalScreenshot = null;
    report.finalScreenshotError = err.message;
  }

  writeReport(report);
  await shutdown('self-check finished');
  return report;
}

function writeReport(report) {
  fs.mkdirSync(CHECKS_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(CHECKS_DIR, 'selfcheck-report.json'),
    JSON.stringify(report, null, 2),
    'utf8'
  );

  const lines = [];
  lines.push('MacToFan self-check');
  lines.push(`result: ${report.passed ? 'PASS' : 'FAIL'}`);
  lines.push(`started: ${report.startedAt}`);
  lines.push(`finished: ${report.finishedAt}`);
  lines.push(`duration: ${report.durationMs} ms`);
  lines.push(`steps: ${report.stepsTotal ?? report.steps.length}, failed: ${report.stepsFailed ?? '?'}`);
  if (report.memory) {
    lines.push(`memory: ${report.memory.totalWorkingSetMb} MB working set across ${report.memory.processes.length} processes`);
    lines.push(`main process: ${report.memory.mainRssMb} MB resident`);
  }
  lines.push('');
  for (const step of report.steps) {
    lines.push(`${step.ok ? 'PASS' : 'FAIL'}  ${step.ms} ms  ${step.name}`);
    if (step.error) lines.push(`      ${step.error}`);
  }
  if (report.errors.length > 0) {
    lines.push('');
    lines.push('errors:');
    for (const error of report.errors) {
      lines.push(`  ${error.step}: ${error.message}`);
      if (error.screenshot) lines.push(`    screenshot: ${error.screenshot}`);
    }
  }
  fs.writeFileSync(path.join(CHECKS_DIR, 'selfcheck-latest.txt'), `${lines.join('\n')}\n`, 'utf8');
}

module.exports = { runSelfCheck };
