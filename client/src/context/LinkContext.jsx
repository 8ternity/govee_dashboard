import { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { api } from '../api';
import { t } from '../i18n';
import { kelvinToHex } from '../utils/kelvin';

const LinkContext = createContext(null);

export const DEFAULT_UI_STATE = {
  on: false,
  brightness: 50,
  color: '#ffffff',
  activeFx: null,
  online: true,
};

function stateFromLive(status, activeFx = null) {
  if (!status) return { ...DEFAULT_UI_STATE, activeFx, online: false };
  return {
    on: Boolean(status.on),
    brightness: status.brightness ?? 50,
    color: status.color ?? '#ffffff',
    activeFx,
    online: true,
  };
}

function readActiveFx(saved) {
  if (typeof saved === 'string') return saved || null;
  return saved?.activeFx ?? null;
}

// Reconstruit un état d'interface à partir de la sauvegarde du dernier état
// connu. Compatibilité avec l'ancien format (chaîne « activeFx » seule).
function stateFromSaved(saved) {
  if (typeof saved === 'string') {
    return { ...DEFAULT_UI_STATE, activeFx: saved, online: true };
  }
  if (!saved || typeof saved !== 'object') return null;
  return {
    on: Boolean(saved.on),
    brightness: saved.brightness ?? 50,
    color: saved.color ?? '#ffffff',
    activeFx: saved.activeFx ?? null,
    online: saved.online !== false,
  };
}

function isGroupLinked(ids) {
  return ids.size >= 2;
}

export function LinkProvider({ children, deviceIds = [] }) {
  const [linkedIds, setLinkedIds] = useState(new Set());
  const [deviceStates, setDeviceStates] = useState({});
  const [linkedState, setLinkedState] = useState(DEFAULT_UI_STATE);
  const [ready, setReady] = useState(false);
  const persistTimer = useRef(null);
  const persistPendingRef = useRef({});
  const activeFxRef = useRef({ linked: null, devices: {} });
  const deviceIdsRef = useRef(deviceIds);
  deviceIdsRef.current = deviceIds;

  // Les patchs se FUSIONNENT : un nouvel appel ne doit jamais annuler un
  // patch en attente (ex. le patch « link » programmé par toggleLinked ne
  // doit pas être perdu quand l'effet de persistance des états se déclenche).
  const persist = useCallback((patch) => {
    Object.assign(persistPendingRef.current, patch);
    if (persistTimer.current) clearTimeout(persistTimer.current);
    persistTimer.current = setTimeout(() => {
      const pending = persistPendingRef.current;
      persistPendingRef.current = {};
      api.updateSettings(pending).catch(() => {});
    }, 250);
  }, []);

  const persistLink = useCallback(
    (ids) => {
      persist({
        link: {
          enabled: ids.size >= 2,
          deviceIds: [...ids],
        },
      });
    },
    [persist]
  );

  // Chaque changement d'état (liens inclus) est persévéré : le dernier état
  // connu est ainsi restauré au prochain démarrage, même si les lumières sont
  // momentanément injoignables.
  useEffect(() => {
    if (!ready) return;
    persist({ linkedState, deviceStates });
  }, [ready, linkedState, deviceStates, persist]);

  // Fusionne les statuts réels dans l'état courant SANS écraser le dernier
  // état sauvegardé : une lumière qui ne répond pas garde ses valeurs, seul
  // le badge « hors ligne » reflète l'échec de la sonde.
  const applyLiveToState = useCallback((live, validIds) => {
    const ids = deviceIdsRef.current;
    setDeviceStates((prev) => {
      const next = { ...prev };
      for (const id of ids) {
        if (!(id in live)) continue;
        const fx = activeFxRef.current.devices[id] ?? null;
        if (live[id]) next[id] = stateFromLive(live[id], fx);
        else if (next[id]) next[id] = { ...next[id], online: false };
        else next[id] = { ...DEFAULT_UI_STATE, online: false };
      }
      return next;
    });

    if (validIds.length >= 2) {
      const primary = validIds[0];
      const fx =
        activeFxRef.current.linked ??
        activeFxRef.current.devices[primary] ??
        null;
      if (live[primary]) {
        const allOnline = validIds.every((id) => live[id]);
        setLinkedState((prev) => ({
          ...stateFromLive(live[primary], fx),
          online: allOnline,
        }));
      } else {
        setLinkedState((prev) => ({ ...prev, online: false }));
      }
    }
  }, []);

  const refreshLiveStatus = useCallback(
    async (ids) => {
      let live = null;
      try {
        live = await api.getDevicesStatus([...new Set(ids)]);
      } catch {
        // Erreur explicite du serveur (ex. port 4002 occupé) : on garde
        // l'état courant plutôt que de marquer les lumières hors ligne.
        return;
      }
      if (!live) return;
      applyLiveToState(live, isGroupLinked(linkedIds) ? [...linkedIds] : []);
    },
    [linkedIds, applyLiveToState]
  );

  useEffect(() => {
    if (deviceIds.length === 0) {
      setReady(true);
      return;
    }

    let cancelled = false;

    async function init() {
      setReady(false);
      try {
        const settings = await api.getSettings();
        if (cancelled) return;

        const savedIds = settings.link?.deviceIds || [];
        const validIds = savedIds.filter((id) =>
          deviceIdsRef.current.includes(id)
        );

        activeFxRef.current = {
          linked: readActiveFx(settings.linkedState),
          devices: Object.fromEntries(
            Object.entries(settings.deviceStates || {}).map(([id, s]) => [
              id,
              readActiveFx(s),
            ])
          ),
        };

        // 1. Restaurer immédiatement les liens et le dernier état connu —
        //    sans toucher au réseau.
        const restored = {};
        for (const id of deviceIdsRef.current) {
          const st = stateFromSaved(settings.deviceStates?.[id]);
          if (st) restored[id] = st;
        }
        setDeviceStates(restored);

        if (validIds.length >= 2) {
          const savedLinkedRaw =
            typeof settings.linkedState === 'string'
              ? { activeFx: settings.linkedState }
              : settings.linkedState;
          setLinkedIds(new Set(validIds));
          setLinkedState(stateFromSaved(savedLinkedRaw) ?? DEFAULT_UI_STATE);
        }

        setReady(true);

        // 2. Puis sonder l'état réel des lumières en arrière-plan. Si la
        //    sonde échoue (port 4002 occupé, réseau indisponible), l'état
        //    restauré est conservé tel quel.
        let live = null;
        try {
          live = await api.getDevicesStatus(deviceIdsRef.current);
        } catch {
          return;
        }
        if (cancelled || !live) return;
        applyLiveToState(live, validIds);
      } catch {
        if (!cancelled) setReady(true);
      }
    }

    init();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceIds.join(','), applyLiveToState]);

  const groupLinked = isGroupLinked(linkedIds);

  const isLinked = useCallback(
    (id) => groupLinked && linkedIds.has(id),
    [groupLinked, linkedIds]
  );

  const getState = useCallback(
    // Toujours l'état réel de CETTE lumière, même liée : un preset à
    // configuration unique (ex. « Police Red/Blue ») donne des couleurs
    // différentes à chaque lumière, et l'affichage doit le refléter.
    (deviceId) => deviceStates[deviceId] || DEFAULT_UI_STATE,
    [deviceStates]
  );

  const patchState = useCallback(
    (deviceId, patch) => {
      const fxPatch = patch.activeFx !== undefined ? { activeFx: patch.activeFx } : null;

      // Mise à jour de la lumière visée uniquement : ne pas propager le
      // patch à tout le groupe, sinon l'application d'un preset à
      // configuration unique écraserait les couleurs différentes.
      // (La diffusion groupée est faite par control() + refreshLiveStatus.)
      setDeviceStates((prev) => {
        const next = {
          ...prev,
          [deviceId]: { ...(prev[deviceId] || DEFAULT_UI_STATE), ...patch },
        };
        if (fxPatch) activeFxRef.current.devices[deviceId] = patch.activeFx;
        return next;
      });

      // linkedState = snapshot de la lumière primaire du groupe.
      if (groupLinked && [...linkedIds][0] === deviceId) {
        setLinkedState((prev) => {
          if (fxPatch) activeFxRef.current.linked = patch.activeFx;
          return { ...prev, ...patch };
        });
      }
    },
    [groupLinked, linkedIds]
  );

  const toggleLinked = (id) => {
    const next = new Set(linkedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);

    setLinkedIds(next);

    if (isGroupLinked(next)) {
      const primary = [...next][0];
      setLinkedState(deviceStates[primary] || DEFAULT_UI_STATE);
    }

    persistLink(next);
  };

  const getTargetIds = useCallback(
    (deviceId) => {
      if (!groupLinked || !linkedIds.has(deviceId)) return [deviceId];
      return [...linkedIds];
    },
    [groupLinked, linkedIds]
  );

  const control = useCallback(
    async (deviceId, body) => {
      const ids = getTargetIds(deviceId);
      const offline = ids.filter((id) => deviceStates[id]?.online === false);
      if (offline.length > 0) {
        throw new Error(t('link.offlineError'));
      }
      const { effectId, ...payload } = body;

      if (payload.action === 'on') patchState(deviceId, { on: true });
      if (payload.action === 'off') patchState(deviceId, { on: false });
      if (payload.action === 'brightness') patchState(deviceId, { brightness: payload.brightness });
      if (payload.action === 'color') {
        const { r, g, b } = payload.color;
        const hex =
          '#' +
          [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('');
        patchState(deviceId, { color: hex, activeFx: null });
      }
      if (payload.action === 'ptReal' && effectId) {
        patchState(deviceId, { activeFx: effectId });
      }
      if (payload.action === 'kelvin' && effectId) {
        patchState(deviceId, {
          activeFx: effectId,
          color: kelvinToHex(payload.kelvin),
        });
      }
      if (payload.action === 'lighting') {
        patchState(deviceId, {
          on: true,
          color: kelvinToHex(payload.kelvin),
          activeFx: effectId ?? null,
        });
      }

      if (ids.length === 1) {
        await api.controlDevice(ids[0], payload);
      } else {
        await api.controlDevices(ids, payload);
      }

      await refreshLiveStatus(ids);
    },
    [getTargetIds, patchState, refreshLiveStatus, deviceStates]
  );

  return (
    <LinkContext.Provider
      value={{
        groupLinked,
        linkedIds,
        ready,
        toggleLinked,
        getState,
        patchState,
        control,
        isLinked,
        refreshLiveStatus,
        getTargetIds,
      }}
    >
      {children}
    </LinkContext.Provider>
  );
}

export function useLink() {
  const ctx = useContext(LinkContext);
  if (!ctx) throw new Error('useLink hors LinkProvider');
  return ctx;
}
