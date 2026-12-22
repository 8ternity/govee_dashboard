import { useState, useEffect, forwardRef, useImperativeHandle } from 'react';
import { Check, Combine, Link2, Loader2, Palette, Pencil, Trash2 } from 'lucide-react';
import { api } from '../api';
import { t, useT } from '../i18n';
import { useLink } from '../context/LinkContext';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Slider } from './ui/slider';
import { Switch } from './ui/switch';
import { Checkbox } from './ui/checkbox';
import { cn } from '@/lib/utils';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog';

function hexToRgb(hex) {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

function rgbToHex(color) {
  // Tolérant : accepte déjà-hex ou un objet {r,g,b} (format stocké serveur).
  if (typeof color === 'string') return color.toLowerCase();
  if (!color || typeof color !== 'object') return '#ffffff';
  const parts = [color.r, color.g, color.b].map((c) => {
    const n = Number(c);
    if (!Number.isFinite(n)) return '00';
    return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  });
  return '#' + parts.join('');
}

function presetDeviceIds(preset) {
  return (preset?.targets || [])
    .filter((x) => x.type === 'device')
    .map((x) => x.id);
}

// Preset à scène/effet (état partagé avec commands/activeFx) : la config
// n'est pas éditable par lumière, mais les lumières visées restent modifiables.
function isEffectPreset(preset) {
  if (!preset) return false;
  if (preset.state?.activeFx) return true;
  return Object.values(preset.states ?? {}).some((s) => s?.activeFx);
}

function colorName(hex) {
  const key = `color.${(hex || '').toLowerCase()}`;
  const name = t(key);
  return name === key ? null : name;
}

function effectDisplayName(item) {
  const key = `fx.lighting.${item.id ?? ''}`;
  const translated = t(key);
  return translated === key ? item.name : translated;
}
// `color` peut être un hex string (état local) ou un objet {r,g,b}
// (état de preset servi par le serveur) — rgbToHex normalise les deux.
function describeCurrent(activeFx, color, effects) {
  if (activeFx) {
    const dash = activeFx.indexOf('-');
    if (dash > 0) {
      const tab = activeFx.slice(0, dash);
      const id = activeFx.slice(dash + 1);
      const item = (effects?.[tab] || []).find((i) => i.id === id);
      if (item) {
        return {
          kind: tab,
          name: item.kelvin ? `${effectDisplayName(item)} · ${item.kelvin}K` : effectDisplayName(item),
          isEffect: true,
        };
      }
    }
    return { kind: 'fx', name: activeFx, isEffect: true };
  }
  const hex = (rgbToHex(color) || '#ffffff').toUpperCase();
  return { kind: 'color', name: colorName(hex) || hex, hex, isEffect: false };
}

function buildPresetName(state, effects) {
  const desc = describeCurrent(state.activeFx, state.color, effects);
  return `${desc.name} - ${state.brightness ?? 50}%`;
}

function resolveCommandsForState(state, effects) {
  if (!state.activeFx) return null;
  const dash = state.activeFx.indexOf('-');
  if (dash > 0) {
    const tab = state.activeFx.slice(0, dash);
    const id = state.activeFx.slice(dash + 1);
    const item = (effects?.[tab] || []).find((i) => i.id === id);
    if (item) return item.commands?.length ? item.commands : null;
  }
  return null;
}

function resolveKelvinForState(state, effects) {
  if (state.activeFx) {
    const dash = state.activeFx.indexOf('-');
    if (dash > 0) {
      const tab = state.activeFx.slice(0, dash);
      const id = state.activeFx.slice(dash + 1);
      const item = (effects?.[tab] || []).find((i) => i.id === id);
      if (item?.kelvin) return item.kelvin;
    }
  }
  return state.kelvin ?? undefined;
}

function targetKey(targets) {
  return targets
    .filter((t) => t.type === 'device')
    .map((t) => t.id)
    .sort()
    .join(',');
}

// Un preset est visible depuis une carte si le preset vise cette lumière —
// un seul bouton « Appliquer » pilotera TOUTES les lumières du preset
// (l'application est gérée côté serveur, par le preset entier).
function getPresetsForCard(device, presets, linkedIds, groupLinked, isLinked) {
  if (groupLinked && isLinked(device.id)) {
    const linkedSet = new Set([...linkedIds]);
    return presets.filter((p) =>
      presetDeviceIds(p).some((id) => linkedSet.has(id))
    );
  }
  return presets.filter((p) =>
    presetDeviceIds(p).some((id) => id === device.id)
  );
}

const DevicePresetSection = forwardRef(function DevicePresetSection(
  {
    device,
    devices = [],
    presets,
    state,
    linkedIds,
    groupLinked,
    isLinked,
    onApplyState,
    onCommandsChange,
    onPresetApplied,
    onError,
    onUpdate,
  },
  ref
) {
  const t = useT();
  const { getState } = useLink();
  const [creating, setCreating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [applying, setApplying] = useState(null);
  const [appliedId, setAppliedId] = useState(null);
  const [effects, setEffects] = useState(null);
  // Mode « configuration unique par lumière » (preset lié uniquement)
  const [uniqueMode, setUniqueMode] = useState(false);
  const [uniqueVals, setUniqueVals] = useState({});
  // Édition (membres du groupe inclus)
  const [editPreset, setEditPreset] = useState(null);
  const [editName, setEditName] = useState('');
  const [editSelectedIds, setEditSelectedIds] = useState(new Set());
  const [editVals, setEditVals] = useState({});
  const [savingEdit, setSavingEdit] = useState(false);

  const isGroupContext = groupLinked && isLinked(device.id);
  const linkedList = [...linkedIds];

  useImperativeHandle(ref, () => ({
    openCreate: () => setCreateOpen(true),
  }));

  useEffect(() => {
    if (!appliedId) return undefined;
    const timer = setTimeout(() => setAppliedId(null), 4000);
    return () => clearTimeout(timer);
  }, [appliedId]);

  useEffect(() => {
    api
      .getEffects(device.sku || 'H16C0')
      .then(setEffects)
      .catch(() => {});
  }, [device.sku]);

  // À l'ouverture du dialogue de création en mode lié : préremplir la config
  // unique de chaque lumière avec son état actuel.
  useEffect(() => {
    if (!createOpen) return;
    if (isGroupContext) {
      const defaults = {};
      for (const id of linkedList) {
        const s = getState(id);
        defaults[id] = {
          brightness: s?.brightness ?? 50,
          color: (s?.color ?? '#ffffff').toLowerCase(),
        };
      }
      setUniqueVals(defaults);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createOpen]);

  const visiblePresets = getPresetsForCard(
    device,
    presets,
    linkedIds,
    groupLinked,
    isLinked
  );

  const deviceLabel = (id) =>
    devices.find((d) => d.id === id)?.label ??
    devices.find((d) => d.id === id)?.deviceName ??
    id;

  const patchUniques = (deviceId, patch) => {
    setUniqueVals((prev) => ({
      ...prev,
      [deviceId]: { ...prev[deviceId], ...patch },
    }));
  };

  const patchEditVals = (deviceId, patch) => {
    setEditVals((prev) => ({
      ...prev,
      [deviceId]: { ...prev[deviceId], ...patch },
    }));
  };

  const activeCommands = state.commands?.length
    ? JSON.stringify(state.commands)
    : null;

  const isPresetActive = (p) => {
    if (p.states) {
      const mine = p.states[device.id];
      if (!mine) return false;
      if (
        mine.brightness != null &&
        state.brightness != null &&
        mine.brightness !== state.brightness
      ) {
        return false;
      }
      return true;
    }
    if (!state.activeFx || p.state?.activeFx !== state.activeFx) return false;
    if (
      p.state?.brightness != null &&
      state.brightness != null &&
      p.state.brightness !== state.brightness
    ) {
      return false;
    }
    return true;
  };

  const activePresetId =
    visiblePresets.find(isPresetActive)?.id ??
    visiblePresets.find(
      (p) =>
        p.state.commands?.length &&
        activeCommands &&
        JSON.stringify(p.state.commands) === activeCommands
    )?.id ??
    null;

  const desc = describeCurrent(state.activeFx, state.color, effects);
  const suggestedName = buildPresetName(state, effects);

  const handleCreate = async () => {
    const presetName = name.trim() || suggestedName;
    if (!presetName) return;

    const targets = isGroupContext
      ? linkedList.map((id) => ({ type: 'device', id }))
      : [{ type: 'device', id: device.id }];

    setCreating(true);
    try {
      const payload = {
        name: presetName,
        targets,
        state: {
          on: state.on,
          brightness: state.brightness,
          color: hexToRgb(state.color),
          activeFx: state.activeFx,
          kelvin: resolveKelvinForState(state, effects),
          commands: resolveCommandsForState(state, effects),
        },
      };
      if (uniqueMode && isGroupContext) {
        payload.states = Object.fromEntries(
          linkedList.map((id) => [
            id,
            {
              on: true,
              brightness: uniqueVals[id]?.brightness ?? 50,
              color: hexToRgb(uniqueVals[id]?.color ?? '#ffffff'),
            },
          ])
        );
      }
      await api.addPreset(payload);
      setName('');
      setUniqueMode(false);
      setCreateOpen(false);
      onUpdate();
    } catch (err) {
      onError(err.message);
    } finally {
      setCreating(false);
    }
  };

  const handleApply = async (preset) => {
    setApplying(preset.id);
    try {
      await api.applyPreset(preset.id);
      // Un patch par lumière visée : chaque lumière reçoit SA configuration
      // du preset (ex. rouge pour LEFT, bleu pour RIGHT), même liées.
      const patchFor = (appliedState) => {
        const patch = {};
        if (!appliedState) return patch;
        if (appliedState.on !== undefined) patch.on = appliedState.on;
        if (appliedState.brightness !== undefined) patch.brightness = appliedState.brightness;
        if (appliedState.color) patch.color = rgbToHex(appliedState.color);
        if (appliedState.activeFx) patch.activeFx = appliedState.activeFx;
        else if (appliedState.color) patch.activeFx = null;
        return patch;
      };
      for (const targetId of presetDeviceIds(preset)) {
        const patch = patchFor(preset.states?.[targetId] ?? preset.state);
        if (Object.keys(patch).length) onApplyState(targetId, patch);
      }
      const primaryApplied = preset.states?.[device.id] ?? preset.state;
      if (primaryApplied?.commands?.length) onCommandsChange?.(primaryApplied.commands);
      else onCommandsChange?.(null);
      onPresetApplied?.(preset.name);
      setAppliedId(preset.id);
    } catch (err) {
      onError(err.message);
    } finally {
      setApplying(null);
    }
  };

  const handleDelete = async (id) => {
    try {
      await api.deletePreset(id);
      onUpdate();
    } catch (err) {
      onError(err.message);
    }
  };

  const openEdit = (p) => {
    setEditPreset(p);
    setEditName(p.name || '');
    setEditSelectedIds(new Set(presetDeviceIds(p)));

    // Valeurs par rangée ; pour les lumières sans config individuelle du
    // preset, on démarre sur la config partagée du preset (logique de
    // groupage : appliquer le preset actuel à d'autres lumières).
    const vals = {};
    const fx = isEffectPreset(p);
    const shared = !fx && p.state?.color
      ? {
          brightness: p.state.brightness ?? 50,
          color: rgbToHex(p.state.color),
        }
      : null;
    for (const id of presetDeviceIds(p)) {
      const own = p.states?.[id] ?? p.state;
      if (own && !own.activeFx) {
        vals[id] = {
          brightness: own.brightness ?? 50,
          color: own.color ? rgbToHex(own.color) : (state.color || '#ffffff').toLowerCase(),
        };
      } else if (own && own.activeFx) {
        // Preset à effet : l'effet reste partagé, mais l'intensité sauvegardée
        // est affichée et éditable par lumière.
        vals[id] = { brightness: own.brightness ?? 50, color: null };
      }
    }
    if (shared) {
      for (const id of presetDeviceIds(p)) {
        if (!vals[id]) vals[id] = shared;
      }
    }
    // Preset à effet sans valeurs préchargées : chaque lumière vise
    // l'intensité partagée sauvegardée du preset.
    if (fx) {
      for (const id of presetDeviceIds(p)) {
        if (!vals[id]) vals[id] = { brightness: p.state?.brightness ?? 50, color: null };
      }
    }
    setEditVals(vals);
  };

  const toggleEditLight = (id, checked) => {
    setEditSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    if (!checked) return;
    setEditVals((prev) => {
      if (prev[id]) return prev;
      // Nouvelle lumière ajoutée au groupe : on part de la config partagée
      // du preset (ou de son état actuel si le preset n'en a pas).
      const fx = isEffectPreset(editPreset);
      if (fx) {
        return {
          ...prev,
          [id]: { brightness: editPreset?.state?.brightness ?? 50, color: null },
        };
      }
      const shared = editPreset?.state?.color
        ? {
            brightness: editPreset.state.brightness ?? 50,
            color: rgbToHex(editPreset.state.color),
          }
        : null;
      if (shared) return { ...prev, [id]: shared };
      const cur = getState(id);
      return {
        ...prev,
        [id]: {
          brightness: cur?.brightness ?? 50,
          color: (cur?.color ?? '#ffffff').toLowerCase(),
        },
      };
    });
  };

  const editDesc = editPreset
    ? describeCurrent(editPreset.state?.activeFx, editPreset.state?.color, effects)
    : null;

  const handleSaveEdit = async () => {
    if (!editPreset) return;
    const ids = [...editSelectedIds];
    if (!ids.length) return;
    setSavingEdit(true);
    try {
      const nextName = editName.trim() || editPreset.name;
      const payload = {
        name: nextName,
        targets: ids.map((id) => ({ type: 'device', id })),
      };
      if (isEffectPreset(editPreset)) {
        // Preset à effet : l'effet reste partagé, mais l'intensité peut être
        // ajustée par lumière (elle est appliquée avant les commandes d'effet
        // par le serveur). Un gris/kelvin est conservé tel quel.
        const base = editPreset.state ?? {};
        payload.state = {
          ...base,
          brightness: editVals[ids[0]]?.brightness ?? base.brightness ?? 50,
        };
        if (ids.length >= 2) {
          payload.states = Object.fromEntries(
            ids.map((id) => [
              id,
              {
                ...base,
                brightness: editVals[id]?.brightness ?? base.brightness ?? 50,
              },
            ])
          );
        } else if (editPreset.states) {
          payload.states = {};
        }
      } else {
        payload.state = {
          ...editPreset.state,
          brightness: editVals[ids[0]]?.brightness ?? 50,
          color: hexToRgb(editVals[ids[0]]?.color ?? '#ffffff'),
        };
        if (ids.length >= 2) {
          payload.states = Object.fromEntries(
            ids.map((id) => [
              id,
              {
                on: true,
                brightness: editVals[id]?.brightness ?? 50,
                color: hexToRgb(editVals[id]?.color ?? '#ffffff'),
              },
            ])
          );
        } else if (editPreset.states) {
          // Repassé à une seule lumière : on retire la config unique.
          payload.states = {};
        }
      }
      await api.updatePreset(editPreset.id, payload);
      setEditPreset(null);
      onUpdate();
    } catch (err) {
      onError(err.message);
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div className="space-y-2">
      {visiblePresets.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {visiblePresets.map((p) => {
            const ids = presetDeviceIds(p);
            // Preset groupé : config indépendante par lumière (states) sur 2+
            // lumières. Preset lié : état partagé sur 2+ lumières liées.
            const isGrouped = Boolean(p.states) && ids.length >= 2;
            const isLinkedCombo = !isGrouped && ids.length >= 2;
            return (
            <div
              key={p.id}
              className={cn(
                'bg-secondary/60 hover:bg-secondary group relative flex items-center gap-1 overflow-hidden rounded-md border px-2 py-1 transition-colors',
                isGrouped && 'border-success/50 bg-success/10 hover:bg-success/20',
                isLinkedCombo && 'border-primary/40 bg-primary/5 hover:bg-primary/10',
                isGroupContext &&
                  !isGrouped &&
                  !isLinkedCombo &&
                  'border-success/50 bg-success/10 hover:bg-success/20',
                activePresetId === p.id && 'border-primary bg-primary/10',
                appliedId === p.id && 'preset-glow'
              )}
            >
              {isGrouped && (
                <span
                  className="text-success bg-success/15 flex shrink-0 items-center rounded-full p-1"
                  title={t('preset.uniqueIconTitle')}
                >
                  <Palette className="size-3" />
                </span>
              )}
              {isLinkedCombo && (
                <span
                  className="text-primary bg-primary/15 flex shrink-0 items-center rounded-full p-1"
                  title={t('preset.badgeLinkedTitle')}
                >
                  <Link2 className="size-3" />
                </span>
              )}
              <Button
                variant="ghost"
                size="sm"
                className={cn(
                  'h-6 px-1 text-xs font-normal',
                  activePresetId === p.id && 'font-medium text-primary'
                )}
                disabled={applying === p.id}
                onClick={() => handleApply(p)}
                title={
                  isGrouped
                    ? t('preset.uniqueIconTitle')
                    : isLinkedCombo
                      ? t('preset.badgeLinkedTitle')
                      : undefined
                }
              >
                {applying === p.id ? <Loader2 className="size-3 animate-spin" /> : p.name}
              </Button>
              {isGrouped && (
                <span
                  className="text-success bg-success/15 shrink-0 rounded-sm px-1 py-px text-[10px] font-medium"
                  title={t('preset.uniqueIconTitle')}
                >
                  {t('preset.badgeGrouped')}
                </span>
              )}
              {isLinkedCombo && (
                <span
                  className="text-primary bg-primary/15 shrink-0 rounded-sm px-1 py-px text-[10px] font-medium"
                  title={t('preset.badgeLinkedTitle')}
                >
                  {t('preset.badgeLinked')}
                </span>
              )}
              {!p.states && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-muted-foreground hover:text-primary size-6 opacity-60 hover:opacity-100"
                  onClick={() => openEdit(p)}
                  aria-label={`${t('preset.group')} — ${p.name}`}
                  title={t('preset.group')}
                >
                  <Combine className="size-3" />
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                className="text-muted-foreground hover:text-primary size-6 opacity-60 hover:opacity-100"
                onClick={() => openEdit(p)}
                aria-label={`${t('preset.edit')} ${p.name}`}
                title={t('preset.edit')}
              >
                <Pencil className="size-3" />
              </Button>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground hover:text-destructive size-6 opacity-60 hover:opacity-100"
                    aria-label={`${t('preset.delete')} ${p.name}`}
                  >
                    <Trash2 className="size-3" />
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t('preset.deleteTitle')}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {t('preset.deleteDescription', { name: p.name })}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t('preset.cancel')}</AlertDialogCancel>
                    <AlertDialogAction
                      variant="destructive"
                      onClick={() => handleDelete(p.id)}
                    >
                      {t('preset.delete')}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
            );
          })}
        </div>
      )}

      <Dialog
        open={createOpen}
        onOpenChange={(v) => {
          setCreateOpen(v);
          if (!v) {
            setName('');
            setUniqueMode(false);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('preset.createTitle')}</DialogTitle>
            <DialogDescription>
              {t('preset.createDescription')}
              {isGroupContext
                ? t('preset.createDescriptionLinked')
                : t('preset.createDescriptionSingle')}.
            </DialogDescription>
          </DialogHeader>

          {!uniqueMode && (
            <div className="bg-muted/40 space-y-2 rounded-md border p-3 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">{t('preset.level')}</span>
                <span className="tabular-nums font-medium">{state.brightness ?? 50}%</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">{t('preset.modeSceneColor')}</span>
                <span className="flex min-w-0 items-center gap-2 font-medium">
                  {desc.hex && (
                    <span
                      className="border-border size-3.5 shrink-0 rounded-full border"
                      style={{ background: desc.hex }}
                      aria-hidden
                    />
                  )}
                  <span className="truncate">{desc.name}</span>
                </span>
              </div>
            </div>
          )}

          {isGroupContext && !uniqueMode && (
            <div className="space-y-1.5 rounded-md border p-3">
              <div className="flex items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <Label htmlFor="unique-mode">{t('preset.uniqueTitle')}</Label>
                  <p className="text-muted-foreground text-xs">{t('preset.uniqueHint')}</p>
                </div>
                <Switch
                  id="unique-mode"
                  checked={uniqueMode}
                  onCheckedChange={setUniqueMode}
                />
              </div>
            </div>
          )}

          {isGroupContext && uniqueMode && (
            <div className="space-y-2">
              {linkedList.map((id) => {
                const val = uniqueVals[id] ?? { brightness: 50, color: '#ffffff' };
                return (
                  <div key={id} className="rounded-md border p-2.5">
                    <div className="mb-1.5 flex items-center justify-between gap-3">
                      <span className="truncate text-sm font-medium">{deviceLabel(id)}</span>
                      <span className="tabular-nums text-xs text-muted-foreground">
                        {val.brightness}%
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <Slider
                        min={1}
                        max={100}
                        value={[val.brightness]}
                        onValueChange={(v) => patchUniques(id, { brightness: v[0] })}
                        className="flex-1"
                      />
                      <input
                        type="color"
                        value={val.color}
                        onChange={(e) => patchUniques(id, { color: e.target.value })}
                        className="h-8 w-10 shrink-0 cursor-pointer rounded-md border bg-transparent p-0.5"
                        aria-label={`${t('device.color')} — ${deviceLabel(id)}`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="preset-name">{t('preset.nameOptional')}</Label>
            <Input
              id="preset-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={suggestedName}
              maxLength={60}
            />
            <p className="text-muted-foreground text-xs">
              {t('preset.nameHint', { name: suggestedName })}
            </p>
          </div>

          <DialogFooter>
            <DialogClose asChild>
              <Button variant="secondary">{t('preset.cancel')}</Button>
            </DialogClose>
            <Button onClick={handleCreate} disabled={creating}>
              {creating ? <Loader2 className="animate-spin" /> : <Check />}
              {creating ? t('preset.creating') : t('preset.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(editPreset)}
        onOpenChange={(v) => {
          if (!v) setEditPreset(null);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t('preset.editTitle', { name: editPreset?.name ?? '' })}
            </DialogTitle>
            <DialogDescription>{t('presetsPanel.dialogHint')}</DialogDescription>
          </DialogHeader>

          {editPreset && isEffectPreset(editPreset) && (
            <div className="bg-muted/40 flex items-center justify-between gap-3 rounded-md border p-3 text-sm">
              <span className="text-muted-foreground">{t('preset.modeSceneColor')}</span>
              <span className="flex min-w-0 items-center gap-2 font-medium">
                {editDesc?.hex && (
                  <span
                    className="border-border size-3.5 shrink-0 rounded-full border"
                    style={{ background: editDesc.hex }}
                    aria-hidden
                  />
                )}
                <span className="truncate">{editDesc?.name ?? '—'}</span>
              </span>
            </div>
          )}

          <div className="space-y-2">
            <p className="text-sm font-medium">{t('presetsPanel.includedLights')}</p>
            {devices.map((d) => {
              const checked = editSelectedIds.has(d.id);
              const fx = isEffectPreset(editPreset);
              const val = editVals[d.id];
              return (
                <div
                  key={d.id}
                  className={cn(
                    'rounded-md border p-2.5 transition-colors',
                    checked && 'border-success/50 bg-success/5'
                  )}
                >
                  <div className="flex items-center gap-2.5">
                    <Checkbox
                      id={`edit-light-${d.id}`}
                      checked={checked}
                      onCheckedChange={(v) => toggleEditLight(d.id, v === true)}
                    />
                    <Label
                      htmlFor={`edit-light-${d.id}`}
                      className="min-w-0 flex-1 cursor-pointer truncate"
                    >
                      {deviceLabel(d.id)}
                    </Label>
                    {checked && (
                      <span className="tabular-nums text-xs text-muted-foreground">
                        {val?.brightness ?? 50}%
                      </span>
                    )}
                  </div>
                  {checked && (
                    <div className="mt-2 flex items-center gap-3 pl-6.5">
                      <Slider
                        min={1}
                        max={100}
                        value={[val?.brightness ?? 50]}
                        onValueChange={(v) => patchEditVals(d.id, { brightness: v[0] })}
                        className="flex-1"
                        aria-label={`${t('preset.level')} — ${deviceLabel(d.id)}`}
                      />
                      {!fx && (
                        <input
                          type="color"
                          value={val?.color ?? '#ffffff'}
                          onChange={(e) => patchEditVals(d.id, { color: e.target.value })}
                          className="h-8 w-10 shrink-0 cursor-pointer rounded-md border bg-transparent p-0.5"
                          aria-label={`${t('device.color')} — ${deviceLabel(d.id)}`}
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="edit-preset-name">{t('preset.nameOptional')}</Label>
            <Input
              id="edit-preset-name"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              maxLength={60}
            />
          </div>

          <DialogFooter>
            <DialogClose asChild>
              <Button variant="secondary">{t('preset.cancel')}</Button>
            </DialogClose>
            <Button
              onClick={handleSaveEdit}
              disabled={savingEdit || editSelectedIds.size === 0}
            >
              {savingEdit ? <Loader2 className="animate-spin" /> : <Check />}
              {savingEdit ? t('preset.saving') : t('device.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
});

export default DevicePresetSection;
