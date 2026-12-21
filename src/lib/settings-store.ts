import type { StampSettings } from '../types';

const SETTINGS_KEY = 'jiddah_stamp_settings_v1';
const LAST_POS_KEY = 'jiddah_stamp_last_pos_v1';
const ONBOARDING_KEY = 'jiddah_stamp_onboarding_v1';

export interface SavedPosition {
  normCenterX: number;
  normCenterY: number;
}

const DEFAULT_SETTINGS: StampSettings = {
  naturalInk: true,
  slightTilt: false,
  rememberPosition: true,
};

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function loadSettings(): StampSettings {
  const raw = safeGet(SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    const parsed = JSON.parse(raw) as Partial<StampSettings>;
    return {
      naturalInk: typeof parsed.naturalInk === 'boolean' ? parsed.naturalInk : DEFAULT_SETTINGS.naturalInk,
      slightTilt: typeof parsed.slightTilt === 'boolean' ? parsed.slightTilt : DEFAULT_SETTINGS.slightTilt,
      rememberPosition:
        typeof parsed.rememberPosition === 'boolean' ? parsed.rememberPosition : DEFAULT_SETTINGS.rememberPosition,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: StampSettings): boolean {
  return safeSet(SETTINGS_KEY, JSON.stringify(settings));
}

export function loadLastPosition(): SavedPosition | null {
  const raw = safeGet(LAST_POS_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SavedPosition>;
    if (
      typeof parsed.normCenterX === 'number' &&
      typeof parsed.normCenterY === 'number' &&
      Number.isFinite(parsed.normCenterX) &&
      Number.isFinite(parsed.normCenterY)
    ) {
      return {
        normCenterX: Math.min(0.98, Math.max(0.02, parsed.normCenterX)),
        normCenterY: Math.min(0.98, Math.max(0.02, parsed.normCenterY)),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveLastPosition(pos: SavedPosition): boolean {
  return safeSet(LAST_POS_KEY, JSON.stringify(pos));
}

export function isOnboardingDone(): boolean {
  return safeGet(ONBOARDING_KEY) === '1';
}

export function markOnboardingDone(): boolean {
  return safeSet(ONBOARDING_KEY, '1');
}
