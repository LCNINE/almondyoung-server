import { localStoragePrefs, type DevicePrefs } from '../core/data/devicePrefs';
import readyUrl from '../assets/voice/announcer/ready.mp3';
import oneMoreUrl from '../assets/voice/announcer/one-more.mp3';
import doneUrl from '../assets/voice/announcer/done.mp3';
import errorUrl from '../assets/voice/announcer/error.mp3';
import alreadyShippedUrl from '../assets/voice/announcer/already-shipped.mp3';
import wrongWaybillUrl from '../assets/voice/announcer/wrong-waybill.mp3';
import cancelUrl from '../assets/voice/announcer/cancel.mp3';

export const AUTO_FORCE_KEY = 'almondwms.ship.autoForce';
export const SHIP_VOICE_KEY = 'almondwms.ship.voice';
export const VOICE_OFF = 'off';
export const VOICE_FEMALE = 'female';

export type VoiceWord =
  '준비' | '하나 더' | '완료' | '오류' | '이미 발송' | '잘못된 송장' | '취소';

const ANNOUNCER_CLIPS: Record<VoiceWord, string> = {
  준비: readyUrl,
  '하나 더': oneMoreUrl,
  완료: doneUrl,
  오류: errorUrl,
  '이미 발송': alreadyShippedUrl,
  '잘못된 송장': wrongWaybillUrl,
  취소: cancelUrl,
};

let playing: HTMLAudioElement | null = null;
let pending: ReturnType<typeof setTimeout> | undefined;

function playClip(word: VoiceWord, afterMs: number): boolean {
  if (typeof Audio === 'undefined') return false;

  clearTimeout(pending);
  playing?.pause();
  pending = setTimeout(() => {
    playing = new Audio(ANNOUNCER_CLIPS[word]);
    void playing.play()?.catch(() => undefined);
  }, afterMs);

  return true;
}

export function readVoice(prefs: DevicePrefs = localStoragePrefs): string {
  return prefs.get(SHIP_VOICE_KEY) ?? '';
}

export function writeVoice(
  name: string,
  prefs: DevicePrefs = localStoragePrefs
): void {
  prefs.set(SHIP_VOICE_KEY, name);
}

export function speak(
  word: VoiceWord,
  voiceName: string,
  afterMs = 0
): boolean {
  if (voiceName === VOICE_OFF) return false;

  return playClip(word, afterMs);
}
