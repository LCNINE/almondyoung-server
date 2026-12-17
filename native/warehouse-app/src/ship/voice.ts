import { localStoragePrefs, type DevicePrefs } from '../core/data/devicePrefs';

export const AUTO_FORCE_KEY = 'almondwms.ship.autoForce';
export const SHIP_VOICE_KEY = 'almondwms.ship.voice';
export const VOICE_OFF = 'off';

export type VoiceWord =
  '준비' | '하나 더' | '완료' | '오류' | '이미 발송' | '잘못된 송장';

export function koreanVoices(): SpeechSynthesisVoice[] {
  if (typeof speechSynthesis === 'undefined') return [];

  return speechSynthesis.getVoices().filter((v) => v.lang.startsWith('ko'));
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

export function speak(word: VoiceWord, voiceName: string): boolean {
  if (voiceName === VOICE_OFF || typeof speechSynthesis === 'undefined')
    return false;

  const voices = koreanVoices();
  const voice = voices.find((v) => v.name === voiceName) ?? voices[0];
  if (!voice) return false;

  const utterance = new SpeechSynthesisUtterance(word);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  utterance.rate = 1.2;
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);

  return true;
}
