import * as govee from './govee.js';
import { store } from '../storage/store.js';
import { resolveEffectByKey } from './effects.js';
import { AppError } from '../errors.js';
import { t, DEFAULT_LOCALE } from '../i18n.js';

export function resolvePresetDevices(preset) {
  const devices = store.getDevices();
  const groups = store.getGroups();
  const missingTargets = [];
  const resolved = [];
  const seen = new Set();

  const addDevice = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    const d = devices.find((dev) => dev.id === id);
    if (!d) {
      missingTargets.push(id);
      return;
    }
    resolved.push({
      id: d.id,
      ip: d.ip,
      // Configuration individuelle du preset « effet unique », sinon état
      // partagé (rétrocompatibilité avec les presets sans `states`).
      state: preset.states?.[d.id] ?? preset.state,
    });
  };

  for (const target of preset.targets ?? []) {
    if (target.type === 'device') {
      addDevice(target.id);
    } else if (target.type === 'group') {
      const g = groups.find((gr) => gr.id === target.id);
      if (g) {
        for (const id of g.deviceIds) addDevice(id);
      } else {
        missingTargets.push(target.id);
      }
    }
  }
  return { devices: resolved, missingTargets };
}

export function resolvePresetIps(preset) {
  const { devices, missingTargets } = resolvePresetDevices(preset);
  return { ips: [...new Set(devices.map((d) => d.ip))], missingTargets };
}

export function validatePresetTargets(preset, locale = DEFAULT_LOCALE) {
  const { devices, missingTargets } = resolvePresetDevices(preset);
  const issues = [];
  if (missingTargets.length) {
    issues.push(t(locale, 'preset.missingTargets', { count: missingTargets.length }));
  }
  if (!devices.length) {
    issues.push(t(locale, 'preset.noReachableLights'));
  }
  const isBrokenFx = (s) => s?.activeFx && !s?.commands?.length;
  if (isBrokenFx(preset.state)) {
    issues.push(t(locale, 'preset.effectWithoutCommands'));
  }
  for (const state of Object.values(preset.states ?? {})) {
    if (isBrokenFx(state)) {
      issues.push(t(locale, 'preset.effectWithoutCommands'));
    }
  }
  return {
    ok: issues.length === 0,
    ips: [...new Set(devices.map((d) => d.ip))],
    missingTargets,
    issues,
  };
}

async function applyDeviceState(ip, state) {
  if (!state) return;
  if (state.on !== undefined) {
    await (state.on ? govee.turnOn(ip) : govee.turnOff(ip));
  }
  if (state.brightness !== undefined) {
    await govee.setBrightness(ip, state.brightness);
  }
  if (state.commands?.length) {
    await govee.sendPtReal(ip, state.commands);
    return;
  }
  if (state.kelvin !== undefined) {
    await govee.setColorTemperature(ip, state.kelvin);
    return;
  }
  if (state.color) {
    const { r, g, b } = state.color;
    await govee.setColor(ip, r, g, b);
  }
  if (state.kelvin !== undefined) {
    await govee.setColorTemperature(ip, state.kelvin);
  }
}

export async function applyPreset(preset) {
  const { devices, missingTargets } = resolvePresetDevices(preset);
  if (!devices.length) {
    throw missingTargets.length
      ? new AppError('preset.oldLinkedLights')
      : new AppError('preset.noTargetLights');
  }

  const results = [];
  for (const device of devices) {
    await applyDeviceState(device.ip, device.state);
    if (device.state) results.push(device.ip);
  }
  return results;
}

function getActiveFxForDevice(deviceId) {
  const settings = store.getSettings();
  const { link, linkedState, deviceStates } = settings;
  const perDevice = deviceStates?.[deviceId];
  // Format ancien : string. Format actuel : objet { ..., activeFx }.
  const perDeviceFx =
    typeof perDevice === 'string' ? perDevice : perDevice?.activeFx ?? null;
  if (perDeviceFx) return perDeviceFx;
  if (link?.enabled && link.deviceIds?.includes(deviceId)) {
    return typeof linkedState === 'string'
      ? linkedState
      : linkedState?.activeFx ?? null;
  }
  return null;
}

async function captureDeviceSnapshot(ip) {
  const device = store.getDevices().find((d) => d.ip === ip);
  let live = null;
  try {
    live = await govee.queryStatus(ip);
  } catch {
    live = null;
  }

  const activeFx = device ? getActiveFxForDevice(device.id) : null;
  const effect = device && activeFx
    ? resolveEffectByKey(device.sku || 'H16C0', activeFx)
    : null;

  return {
    ...live,
    activeFx,
    commands: effect?.commands?.length ? effect.commands : null,
    kelvinLighting: effect?.kelvin ?? null,
  };
}

async function restoreSnapshot(ip, snap) {
  if (!snap) return;
  if (snap.on) await govee.turnOn(ip);
  else await govee.turnOff(ip);
  if (snap.brightness !== undefined) await govee.setBrightness(ip, snap.brightness);

  if (snap.commands?.length) {
    await govee.sendPtReal(ip, snap.commands);
    return;
  }
  if (snap.kelvinLighting) {
    await govee.setColorTemperature(ip, snap.kelvinLighting);
    return;
  }

  if (snap.color) await govee.setColor(ip, snap.color.r, snap.color.g, snap.color.b);
  if (snap.kelvin) await govee.setColorTemperature(ip, snap.kelvin);
}

export async function applyPresetWithRestore(presetId, durationSec) {
  const preset = store.getPresets().find((p) => p.id === presetId);
  if (!preset) throw new AppError('preset.notFound', {}, 404);

  const { ips } = resolvePresetIps(preset);
  const snapshots = {};
  for (const ip of ips) {
    try {
      snapshots[ip] = await captureDeviceSnapshot(ip);
    } catch {
      snapshots[ip] = null;
    }
  }

  const applied = await applyPreset(preset);

  // Timer de restauration annulable : le listener Twitch peut prolonger
  // la réaction (ex. gift train) en appelant extend() avec la durée
  // totale souhaitée, mesurée depuis le début de l'application.
  // La restauration n'a lieu qu'une seule fois, sur le snapshot
  // capturé AVANT l'application.
  const startedAt = Date.now();
  let restoreTimer = null;
  let restored = false;

  const restore = async () => {
    if (restored) return;
    restored = true;
    for (const ip of ips) {
      try {
        await restoreSnapshot(ip, snapshots[ip]);
      } catch {
        /* ignore restore errors */
      }
    }
  };

  const scheduleRestore = (delayMs) => {
    if (restoreTimer) clearTimeout(restoreTimer);
    restoreTimer = setTimeout(() => { restore(); }, Math.max(delayMs, 0));
  };

  scheduleRestore(durationSec * 1000);

  return {
    applied,
    ips,
    durationSec,
    // Prolonge jusqu'à totalDurationSec depuis le début de
    // l'application. Retourne le temps restant avant restauration.
    extend(totalDurationSec) {
      if (restored) return 0;
      const remainingMs = startedAt + totalDurationSec * 1000 - Date.now();
      scheduleRestore(remainingMs);
      return Math.max(remainingMs, 0);
    },
  };
}
