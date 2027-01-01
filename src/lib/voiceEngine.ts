import {
  CURRENCY_META,
  VOICE_LANGUAGES,
  type ChimeStyle,
  type CurrencyCode,
  type PaymentMethod,
  type VoiceLanguageCode,
} from '../types';
import {
  isNativeAndroidApp,
  speakNativePayment,
  stopNativeSpeaking,
} from './nativePaymentAlert';

export interface VoiceAlertPayload {
  id: string;
  amount: number;
  currency: CurrencyCode;
  method: PaymentMethod;
  provider: string;
  payerName?: string;
  cardLast4?: string;
}

export interface VoicePreferences {
  language: VoiceLanguageCode;
  voiceRate: number;
  voiceVolume: number;
  chimeStyle: ChimeStyle;
  announcePayer: boolean;
  announceMethod: boolean;
  voiceURI?: string;
}

export interface ActiveVoiceState {
  isSpeaking: boolean;
  currentAlert: VoiceAlertPayload | null;
  currentPhrase: string;
  queueLength: number;
  fallbackNotice: string | null;
}

type StateListener = (state: ActiveVoiceState) => void;

const ONES_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];

const TENS_WORDS = [
  '',
  '',
  'twenty',
  'thirty',
  'forty',
  'fifty',
  'sixty',
  'seventy',
  'eighty',
  'ninety',
];

function twoDigitWords(n: number): string {
  if (n < 20) return ONES_WORDS[n] || '';
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return ones > 0 ? `${TENS_WORDS[tens]} ${ONES_WORDS[ones]}` : TENS_WORDS[tens];
}

function threeDigitWords(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds > 0 && rest > 0) {
    return `${ONES_WORDS[hundreds]} hundred and ${twoDigitWords(rest)}`;
  }
  if (hundreds > 0) {
    return `${ONES_WORDS[hundreds]} hundred`;
  }
  return twoDigitWords(rest);
}

/**
 * Converts a non-negative integer into natural Indian English words
 * (e.g., 340 -> "three hundred and forty", 125000 -> "one lakh twenty five thousand").
 */
export function numberToIndianEnglishWords(value: number): string {
  const n = Math.floor(Math.abs(value));
  if (!Number.isFinite(n)) return 'zero';
  if (n === 0) return 'zero';
  if (n >= 1_000_000_000_000) return String(n);

  const parts: string[] = [];
  let rem = n;

  const crore = Math.floor(rem / 10_000_000);
  if (crore > 0) {
    parts.push(`${numberToIndianEnglishWords(crore)} crore`);
    rem %= 10_000_000;
  }

  const lakh = Math.floor(rem / 100_000);
  if (lakh > 0) {
    parts.push(`${twoDigitWords(lakh)} lakh`);
    rem %= 100_000;
  }

  const thousand = Math.floor(rem / 1_000);
  if (thousand > 0) {
    parts.push(`${twoDigitWords(thousand)} thousand`);
    rem %= 1_000;
  }

  if (rem > 0) {
    if (parts.length > 0 && rem < 100) {
      parts.push(`and ${twoDigitWords(rem)}`);
    } else {
      parts.push(threeDigitWords(rem));
    }
  }

  return parts.join(' ');
}

function capitalizeFirst(text: string): string {
  if (!text) return '';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function formatSpokenAmount(amount: number, currency: CurrencyCode, lang: VoiceLanguageCode): string {
  const rounded = Math.round(Math.max(0, amount) * 100) / 100;
  const whole = Math.floor(rounded);
  const frac = Math.round((rounded - whole) * 100);
  const meta = CURRENCY_META[currency] || CURRENCY_META.INR;

  if (lang === 'en-IN') {
    const wholeWords = numberToIndianEnglishWords(whole);
    const fracWords = frac > 0 ? numberToIndianEnglishWords(frac) : '';
    const minorUnit = frac === 1 && currency === 'INR' ? 'paisa' : meta.minorPlural;

    if (currency === 'INR') {
      if (whole === 0 && frac > 0) {
        return `${capitalizeFirst(fracWords)} ${minorUnit}`;
      }
      if (whole === 1 && frac === 0) {
        return 'One rupee';
      }
      if (whole === 1 && frac > 0) {
        return `Rupee one and ${fracWords} ${minorUnit}`;
      }
      if (frac > 0) {
        return `Rupees ${wholeWords} and ${fracWords} ${minorUnit}`;
      }
      return `Rupees ${wholeWords}`;
    }

    const majorUnit = whole === 1 ? meta.majorSingular : meta.majorPlural;
    if (whole === 0 && frac > 0) {
      return `${capitalizeFirst(fracWords)} ${minorUnit}`;
    }
    if (frac > 0) {
      return `${capitalizeFirst(wholeWords)} ${majorUnit} and ${fracWords} ${minorUnit}`;
    }
    return `${capitalizeFirst(wholeWords)} ${majorUnit}`;
  }

  const regionalUnit: Record<VoiceLanguageCode, Record<CurrencyCode, string>> = {
    'en-IN': { INR: 'rupees', USD: 'dollars', GBP: 'pounds', EUR: 'euros' },
    'hi-IN': { INR: 'रुपये', USD: 'डॉलर', GBP: 'पाउंड', EUR: 'यूरो' },
    'ta-IN': { INR: 'ரூபாய்', USD: 'டாலர்', GBP: 'பவுண்ட்', EUR: 'யூரோ' },
    'te-IN': { INR: 'రూపాయలు', USD: 'డాలర్లు', GBP: 'పౌండ్లు', EUR: 'యూరోలు' },
    'kn-IN': { INR: 'ರೂಪಾಯಿ', USD: 'ಡಾಲರ್', GBP: 'ಪೌಂಡ್', EUR: 'ಯೂರೋ' },
    'ml-IN': { INR: 'രൂപ', USD: 'ഡോളർ', GBP: 'പൗണ്ട്', EUR: 'യൂറോ' },
    'mr-IN': { INR: 'रुपये', USD: 'डॉलर', GBP: 'पाउंड', EUR: 'युरो' },
    'bn-IN': { INR: 'টাকা', USD: 'ডলার', GBP: 'পাউন্ড', EUR: 'ইউরো' },
    'gu-IN': { INR: 'રૂપિયા', USD: 'ડોલર', GBP: 'પાઉન્ડ', EUR: 'યુરો' },
  };

  const unit = regionalUnit[lang]?.[currency] || meta.majorPlural;
  if (frac > 0) {
    return `${whole}.${String(frac).padStart(2, '0')} ${unit}`;
  }
  return `${whole} ${unit}`;
}

function normalizeWordCasing(word: string): string {
  const letters = word.match(/\p{L}/gu);
  if (!letters || letters.length === 0) return word;

  const hasUpper = letters.some((ch) => ch !== ch.toLowerCase() && ch === ch.toUpperCase());
  const hasLower = letters.some((ch) => ch !== ch.toUpperCase() && ch === ch.toLowerCase());

  // Preserve single-letter initials (e.g. "K") and non-cased scripts (Hindi/Tamil/etc.)
  if (letters.length === 1 && hasUpper) {
    return word;
  }

  // Convert ALL-CAPS ("ANANYA") or all-lowercase ("ananya") to Title Case ("Ananya").
  // Preserve intentional mixed case ("Ananya", "DeSouza", "McDonald").
  if ((hasUpper && !hasLower) || (!hasUpper && hasLower)) {
    const lower = word.toLowerCase();
    return lower.replace(/\p{L}/u, (ch) => ch.toUpperCase());
  }

  return word;
}

/**
 * Normalizes payer names from bank SMS / UPI notifications (often sent in ALL CAPS
 * like "ANANYA" or as VPA handles like "ananya.nair99@okaxis") into natural Title Case
 * so TTS engines pronounce them as words instead of spelling each letter individually.
 */
export function formatPayerNameForSpeech(raw?: string): string {
  if (!raw) return '';
  let value = raw.trim();
  if (!value) return '';

  const isVpa = value.includes('@');
  if (isVpa) {
    const atIdx = value.indexOf('@');
    const handle = atIdx > 0 ? value.slice(0, atIdx) : '';
    const lettersOnly = handle.replace(/[^\p{L}]/gu, '');
    if (lettersOnly.length < 2) {
      return '';
    }
    value = handle;
  }

  value = value.replace(/[_\-./]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!value) return '';

  const tokens = value.split(' ');
  const normalized: string[] = [];

  for (const rawToken of tokens) {
    if (!rawToken) continue;
    let token = rawToken.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
    if (!token) continue;

    if (isVpa) {
      const stripped = token.replace(/\d+/g, '');
      if (stripped) {
        token = stripped;
      } else {
        continue;
      }
    } else if (/^\p{L}{3,}\d{2,}$/u.test(token)) {
      token = token.replace(/\d+$/, '');
    }

    const formatted = normalizeWordCasing(token);
    if (formatted) {
      normalized.push(formatted);
    }
  }

  return normalized.join(' ').trim();
}

export function buildAnnouncementPhrase(
  payload: VoiceAlertPayload,
  prefs: VoicePreferences
): string {
  const spokenAmount = formatSpokenAmount(payload.amount, payload.currency, prefs.language);
  const payer = prefs.announcePayer ? formatPayerNameForSpeech(payload.payerName) : '';
  const isUpi = payload.method === 'upi';

  switch (prefs.language) {
    case 'hi-IN': {
      const payerPart = payer ? `, ${payer} से` : '';
      const methodPart = prefs.announceMethod
        ? isUpi
          ? ', UPI द्वारा'
          : ', कार्ड द्वारा'
        : '';
      return `${spokenAmount} प्राप्त हुए${payerPart}${methodPart}।`;
    }
    case 'ta-IN': {
      const payerPart = payer ? `, ${payer} இடமிருந்து` : '';
      const methodPart = prefs.announceMethod
        ? isUpi
          ? ', UPI மூலம்'
          : ', கார்டு மூலம்'
        : '';
      return `${spokenAmount} பெறப்பட்டது${payerPart}${methodPart}.`;
    }
    case 'te-IN': {
      const payerPart = payer ? `, ${payer} నుండి` : '';
      const methodPart = prefs.announceMethod
        ? isUpi
          ? ', UPI ద్వారా'
          : ', కార్డ్ ద్వారా'
        : '';
      return `${spokenAmount} అందాయి${payerPart}${methodPart}.`;
    }
    case 'kn-IN': {
      const payerPart = payer ? `, ${payer} ಅವರಿಂದ` : '';
      const methodPart = prefs.announceMethod
        ? isUpi
          ? ', UPI ಮೂಲಕ'
          : ', ಕಾರ್ಡ್ ಮೂಲಕ'
        : '';
      return `${spokenAmount} ಸ್ವೀಕರಿಸಲಾಗಿದೆ${payerPart}${methodPart}.`;
    }
    case 'ml-IN': {
      const payerPart = payer ? `, ${payer} ൽ നിന്ന്` : '';
      const methodPart = prefs.announceMethod
        ? isUpi
          ? ', UPI വഴി'
          : ', കാർഡ് വഴി'
        : '';
      return `${spokenAmount} ലഭിച്ചു${payerPart}${methodPart}.`;
    }
    case 'mr-IN': {
      const payerPart = payer ? `, ${payer} कडून` : '';
      const methodPart = prefs.announceMethod
        ? isUpi
          ? ', UPI द्वारे'
          : ', कार्डद्वारे'
        : '';
      return `${spokenAmount} प्राप्त झाले${payerPart}${methodPart}.`;
    }
    case 'bn-IN': {
      const payerPart = payer ? `, ${payer} থেকে` : '';
      const methodPart = prefs.announceMethod
        ? isUpi
          ? ', UPI-এর মাধ্যমে'
          : ', কার্ডের মাধ্যমে'
        : '';
      return `${spokenAmount} পাওয়া গেছে${payerPart}${methodPart}।`;
    }
    case 'gu-IN': {
      const payerPart = payer ? `, ${payer} તરફથી` : '';
      const methodPart = prefs.announceMethod
        ? isUpi
          ? ', UPI દ્વારા'
          : ', કાર્ડ દ્વારા'
        : '';
      return `${spokenAmount} પ્રાપ્ત થયા${payerPart}${methodPart}.`;
    }
    case 'en-IN':
    default: {
      const payerPart = payer ? ` from ${payer}` : '';
      const methodPart = prefs.announceMethod
        ? isUpi
          ? ' on UPI'
          : payload.cardLast4
            ? ` by card ending ${payload.cardLast4.split('').join(' ')}`
            : ' by card'
        : '';
      return `${spokenAmount} received${payerPart}${methodPart}.`;
    }
  }
}

function getLanguageDisplayName(lang: VoiceLanguageCode): string {
  return VOICE_LANGUAGES.find((item) => item.code === lang)?.label || lang;
}

function normalizeLangTag(tag: string): string {
  return tag.trim().toLowerCase().replace(/_/g, '-');
}

function matchesLanguagePrefix(voiceLang: string, targetLang: string): boolean {
  const normVoice = normalizeLangTag(voiceLang);
  const normTarget = normalizeLangTag(targetLang);
  const targetPrefix = normTarget.split('-')[0];
  return normVoice === targetPrefix || normVoice.startsWith(`${targetPrefix}-`);
}

class SoundboxVoiceEngine {
  private audioCtx: AudioContext | null = null;
  private queue: { payload: VoiceAlertPayload; prefs: VoicePreferences }[] = [];
  private speaking = false;
  private currentAlert: VoiceAlertPayload | null = null;
  private currentPhrase = '';
  private fallbackNotice: string | null = null;
  private runId = 0;
  private listeners = new Set<StateListener>();

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getState(): ActiveVoiceState {
    return {
      isSpeaking: this.speaking,
      currentAlert: this.currentAlert,
      currentPhrase: this.currentPhrase,
      queueLength: this.queue.length,
      fallbackNotice: this.fallbackNotice,
    };
  }

  private emit() {
    const snapshot = this.getState();
    this.listeners.forEach((fn) => fn(snapshot));
  }

  public isSpeechSupported(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  public getAvailableVoices(): SpeechSynthesisVoice[] {
    if (!this.isSpeechSupported()) return [];
    return window.speechSynthesis.getVoices();
  }

  public hasVoiceForLanguage(lang: VoiceLanguageCode): boolean {
    if (isNativeAndroidApp()) return true;
    const voices = this.getAvailableVoices();
    if (!voices.length) return lang === 'en-IN';
    return voices.some((v) => matchesLanguagePrefix(v.lang, lang));
  }

  private ensureVoicesLoaded(): Promise<SpeechSynthesisVoice[]> {
    if (!this.isSpeechSupported()) return Promise.resolve([]);
    const immediate = window.speechSynthesis.getVoices();
    if (immediate.length > 0) return Promise.resolve(immediate);

    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.speechSynthesis.removeEventListener?.('voiceschanged', done);
        resolve(window.speechSynthesis.getVoices());
      };
      window.speechSynthesis.addEventListener?.('voiceschanged', done);
      window.setTimeout(done, 250);
    });
  }

  public unlockAudio(): boolean {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!this.audioCtx && AudioCtx) {
        this.audioCtx = new AudioCtx();
      }
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume();
      }
      if (this.isSpeechSupported()) {
        // Warm up speech synthesis engine
        window.speechSynthesis.getVoices();
      }
      return true;
    } catch {
      return false;
    }
  }

  public playChime(style: ChimeStyle, volume: number, method: PaymentMethod): Promise<void> {
    if (style === 'none' || volume <= 0) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) {
          resolve();
          return;
        }
        if (!this.audioCtx) {
          this.audioCtx = new AudioCtx();
        }
        const ctx = this.audioCtx;
        if (ctx.state === 'suspended') {
          void ctx.resume();
        }

        const now = ctx.currentTime;
        const gainLevel = Math.max(0.05, Math.min(0.45, volume * 0.4));

        // Subtle tonal distinction: UPI is bright major fifth, Card is warm harmonic triad
        const tones: { freq: number; start: number; dur: number; type: OscillatorType }[] =
          style === 'classic'
            ? method === 'upi'
              ? [
                  { freq: 783.99, start: 0, dur: 0.14, type: 'sine' },
                  { freq: 1046.5, start: 0.13, dur: 0.28, type: 'sine' },
                ]
              : [
                  { freq: 659.25, start: 0, dur: 0.13, type: 'sine' },
                  { freq: 880.0, start: 0.12, dur: 0.13, type: 'sine' },
                  { freq: 1174.66, start: 0.24, dur: 0.26, type: 'sine' },
                ]
            : style === 'marimba'
              ? [
                  { freq: 523.25, start: 0, dur: 0.16, type: 'triangle' },
                  { freq: 659.25, start: 0.1, dur: 0.16, type: 'triangle' },
                  { freq: 783.99, start: 0.2, dur: 0.28, type: 'triangle' },
                ]
              : [
                  { freq: 987.77, start: 0, dur: 0.1, type: 'sine' },
                  { freq: 1318.51, start: 0.1, dur: 0.24, type: 'sine' },
                ];

        tones.forEach((tone) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = tone.type;
          osc.frequency.setValueAtTime(tone.freq, now + tone.start);

          gain.gain.setValueAtTime(0.001, now + tone.start);
          gain.gain.exponentialRampToValueAtTime(gainLevel, now + tone.start + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0008, now + tone.start + tone.dur);

          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + tone.start);
          osc.stop(now + tone.start + tone.dur + 0.02);
        });

        const totalMs = Math.round(
          Math.max(...tones.map((t) => (t.start + t.dur) * 1000)) + 80
        );
        window.setTimeout(resolve, totalMs);
      } catch {
        resolve();
      }
    });
  }

  public enqueue(payload: VoiceAlertPayload, prefs: VoicePreferences) {
    this.queue.push({ payload, prefs });
    this.emit();
    if (!this.speaking) {
      void this.processNext();
    }
  }

  public speakImmediate(payload: VoiceAlertPayload, prefs: VoicePreferences) {
    this.stop();
    this.enqueue(payload, prefs);
  }

  public stop() {
    this.runId += 1;
    this.queue = [];
    if (isNativeAndroidApp()) {
      void stopNativeSpeaking();
    } else if (this.isSpeechSupported()) {
      window.speechSynthesis.cancel();
    }
    this.speaking = false;
    this.currentAlert = null;
    this.currentPhrase = '';
    this.fallbackNotice = null;
    this.emit();
  }

  private findExactLanguageVoice(
    voices: SpeechSynthesisVoice[],
    lang: VoiceLanguageCode,
    preferredURI?: string
  ): SpeechSynthesisVoice | null {
    if (!voices.length) return null;

    if (preferredURI) {
      const exactPreferred = voices.find(
        (v) => v.voiceURI === preferredURI && matchesLanguagePrefix(v.lang, lang)
      );
      if (exactPreferred) return exactPreferred;
    }

    const normTarget = normalizeLangTag(lang);
    return (
      voices.find((v) => normalizeLangTag(v.lang) === normTarget) ||
      voices.find((v) => matchesLanguagePrefix(v.lang, lang)) ||
      null
    );
  }

  private findEnglishFallbackVoice(
    voices: SpeechSynthesisVoice[],
    preferredURI?: string
  ): SpeechSynthesisVoice | null {
    if (!voices.length) return null;
    if (preferredURI) {
      const preferredEn = voices.find(
        (v) => v.voiceURI === preferredURI && matchesLanguagePrefix(v.lang, 'en-IN')
      );
      if (preferredEn) return preferredEn;
    }
    return (
      voices.find((v) => normalizeLangTag(v.lang) === 'en-in') ||
      voices.find((v) => normalizeLangTag(v.lang) === 'en-gb') ||
      voices.find((v) => normalizeLangTag(v.lang) === 'en-us') ||
      voices.find((v) => matchesLanguagePrefix(v.lang, 'en-IN')) ||
      voices[0] ||
      null
    );
  }

  private resolveBrowserSpeechPlan(
    payload: VoiceAlertPayload,
    prefs: VoicePreferences,
    voices: SpeechSynthesisVoice[]
  ): {
    phrase: string;
    voice: SpeechSynthesisVoice | null;
    lang: string;
    fallbackNotice: string | null;
  } {
    const matchedVoice = this.findExactLanguageVoice(voices, prefs.language, prefs.voiceURI);

    if (prefs.language === 'en-IN') {
      const englishVoice = matchedVoice || this.findEnglishFallbackVoice(voices, prefs.voiceURI);
      return {
        phrase: buildAnnouncementPhrase(payload, prefs),
        voice: englishVoice,
        lang: englishVoice?.lang || 'en-IN',
        fallbackNotice: null,
      };
    }

    if (matchedVoice) {
      return {
        phrase: buildAnnouncementPhrase(payload, prefs),
        voice: matchedVoice,
        lang: matchedVoice.lang || prefs.language,
        fallbackNotice: null,
      };
    }

    // Never feed non-Latin script (Hindi/Tamil/Malayalam/etc.) to an English TTS voice,
    // which silently skips all regional words and only reads Latin tokens like "Ananya UPI 340".
    const englishVoice = this.findEnglishFallbackVoice(voices, prefs.voiceURI);
    const englishPhrase = buildAnnouncementPhrase(payload, {
      ...prefs,
      language: 'en-IN',
    });
    const langLabel = getLanguageDisplayName(prefs.language);

    return {
      phrase: englishPhrase,
      voice: englishVoice,
      lang: englishVoice?.lang || 'en-IN',
      fallbackNotice: `${langLabel} voice pack is not installed in this browser, so the full English announcement was spoken instead.`,
    };
  }

  private async processNext() {
    const myRunId = this.runId;
    const next = this.queue.shift();
    if (!next) {
      this.speaking = false;
      this.currentAlert = null;
      this.currentPhrase = '';
      this.emit();
      return;
    }

    const { payload, prefs } = next;
    const initialPhrase = buildAnnouncementPhrase(payload, prefs);

    this.speaking = true;
    this.currentAlert = payload;
    this.currentPhrase = initialPhrase;
    this.fallbackNotice = null;
    this.emit();

    if (isNativeAndroidApp()) {
      if (prefs.voiceVolume > 0) {
        const nativeResult = await speakNativePayment({
          amount: payload.amount,
          provider: payload.provider || 'UPI',
          payerName: formatPayerNameForSpeech(payload.payerName),
          language: prefs.language,
          voiceRate: prefs.voiceRate,
          voiceVolume: prefs.voiceVolume,
          announcePayer: prefs.announcePayer,
          announceMethod: prefs.announceMethod,
          playChime: prefs.chimeStyle !== 'none',
        });
        if (myRunId !== this.runId) return;
        if (nativeResult.phrase) {
          this.currentPhrase = nativeResult.phrase;
        }
        if (nativeResult.usedFallbackEnglish && prefs.language !== 'en-IN') {
          const langLabel = getLanguageDisplayName(prefs.language);
          this.fallbackNotice = `${langLabel} voice pack is not installed on this phone yet (install via Android Settings → Text-to-Speech). Spoke full English announcement instead.`;
        }
        this.emit();
        if (!nativeResult.ok) {
          await this.playChime(prefs.chimeStyle, prefs.voiceVolume, payload.method);
          if (myRunId !== this.runId) return;
        }
      }
    } else {
      const voices = await this.ensureVoicesLoaded();
      if (myRunId !== this.runId) return;
      const plan = this.resolveBrowserSpeechPlan(payload, prefs, voices);
      this.currentPhrase = plan.phrase;
      this.fallbackNotice = plan.fallbackNotice;
      this.emit();

      await this.playChime(prefs.chimeStyle, prefs.voiceVolume, payload.method);
      if (myRunId !== this.runId || !this.speaking) {
        return;
      }

      if (this.isSpeechSupported() && prefs.voiceVolume > 0) {
        await new Promise<void>((resolve) => {
          try {
            window.speechSynthesis.cancel();
            const utterance = new SpeechSynthesisUtterance(plan.phrase);
            utterance.lang = plan.lang;
            utterance.rate = Math.max(0.6, Math.min(1.5, prefs.voiceRate));
            utterance.volume = Math.max(0, Math.min(1, prefs.voiceVolume));
            utterance.pitch = 1.02;

            if (plan.voice) {
              utterance.voice = plan.voice;
            }

            let settled = false;
            const finish = () => {
              if (!settled) {
                settled = true;
                resolve();
              }
            };

            utterance.onend = finish;
            utterance.onerror = finish;
            // Safety guard in case browser pauses synthesis in background tab
            window.setTimeout(finish, 9000);

            window.speechSynthesis.speak(utterance);
          } catch {
            resolve();
          }
        });
      } else {
        await new Promise((r) => window.setTimeout(r, 1200));
      }
    }

    if (myRunId !== this.runId) return;

    if (this.queue.length > 0) {
      await new Promise((r) => window.setTimeout(r, 250));
      if (myRunId !== this.runId) return;
      void this.processNext();
    } else {
      this.speaking = false;
      this.currentAlert = null;
      this.currentPhrase = '';
      this.emit();
    }
  }
}

export const voiceEngine = new SoundboxVoiceEngine();
