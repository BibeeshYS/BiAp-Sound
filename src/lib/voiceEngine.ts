import {
  CURRENCY_META,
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
}

type StateListener = (state: ActiveVoiceState) => void;

function formatSpokenAmount(amount: number, currency: CurrencyCode, lang: VoiceLanguageCode): string {
  const rounded = Math.round(amount * 100) / 100;
  const whole = Math.floor(rounded);
  const frac = Math.round((rounded - whole) * 100);
  const meta = CURRENCY_META[currency] || CURRENCY_META.INR;

  if (lang === 'en-IN') {
    const unit = whole === 1 ? meta.majorSingular : meta.majorPlural;
    if (frac > 0) {
      return `${whole} ${unit} and ${frac} ${meta.minorPlural}`;
    }
    return `${whole} ${unit}`;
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

export function buildAnnouncementPhrase(
  payload: VoiceAlertPayload,
  prefs: VoicePreferences
): string {
  const spokenAmount = formatSpokenAmount(payload.amount, payload.currency, prefs.language);
  const payer = prefs.announcePayer && payload.payerName?.trim() ? payload.payerName.trim() : '';
  const isUpi = payload.method === 'upi';

  switch (prefs.language) {
    case 'hi-IN': {
      const methodPart = prefs.announceMethod
        ? isUpi
          ? 'UPI द्वारा'
          : 'कार्ड द्वारा'
        : '';
      const payerPart = payer ? `${payer} से ` : '';
      return `${payerPart}${methodPart ? `${methodPart} ` : ''}${spokenAmount} प्राप्त हुए।`.trim();
    }
    case 'ta-IN': {
      const methodPart = prefs.announceMethod ? (isUpi ? 'UPI மூலம் ' : 'கார்டு மூலம் ') : '';
      const payerPart = payer ? `${payer} இடமிருந்து ` : '';
      return `${payerPart}${methodPart}${spokenAmount} பெறப்பட்டது.`;
    }
    case 'te-IN': {
      const methodPart = prefs.announceMethod ? (isUpi ? 'UPI ద్వారా ' : 'కార్డ్ ద్వారా ') : '';
      const payerPart = payer ? `${payer} నుండి ` : '';
      return `${payerPart}${methodPart}${spokenAmount} అందాయి.`;
    }
    case 'kn-IN': {
      const methodPart = prefs.announceMethod ? (isUpi ? 'UPI ಮೂಲಕ ' : 'ಕಾರ್ಡ್ ಮೂಲಕ ') : '';
      const payerPart = payer ? `${payer} ಅವರಿಂದ ` : '';
      return `${payerPart}${methodPart}${spokenAmount} ಸ್ವೀಕರಿಸಲಾಗಿದೆ.`;
    }
    case 'ml-IN': {
      const methodPart = prefs.announceMethod ? (isUpi ? 'UPI വഴി ' : 'കാർഡ് വഴി ') : '';
      const payerPart = payer ? `${payer} ൽ നിന്ന് ` : '';
      return `${payerPart}${methodPart}${spokenAmount} ലഭിച്ചു.`;
    }
    case 'mr-IN': {
      const methodPart = prefs.announceMethod ? (isUpi ? 'UPI द्वारे ' : 'कार्डद्वारे ') : '';
      const payerPart = payer ? `${payer} कडून ` : '';
      return `${payerPart}${methodPart}${spokenAmount} प्राप्त झाले.`;
    }
    case 'bn-IN': {
      const methodPart = prefs.announceMethod ? (isUpi ? 'UPI-এ ' : 'কার্ডের মাধ্যমে ') : '';
      const payerPart = payer ? `${payer} থেকে ` : '';
      return `${payerPart}${methodPart}${spokenAmount} প্রাপ্ত হয়েছে।`;
    }
    case 'gu-IN': {
      const methodPart = prefs.announceMethod ? (isUpi ? 'UPI દ્વારા ' : 'કાર્ડ દ્વારા ') : '';
      const payerPart = payer ? `${payer} તરફથી ` : '';
      return `${payerPart}${methodPart}${spokenAmount} પ્રાપ્ત થયા.`;
    }
    case 'en-IN':
    default: {
      const methodPart = prefs.announceMethod
        ? isUpi
          ? ' on UPI'
          : payload.cardLast4
            ? ` by card ending ${payload.cardLast4.split('').join(' ')}`
            : ' by card'
        : '';
      const payerPart = payer ? ` from ${payer}` : '';
      return `Received ${spokenAmount}${methodPart}${payerPart}.`;
    }
  }
}

class SoundboxVoiceEngine {
  private audioCtx: AudioContext | null = null;
  private queue: { payload: VoiceAlertPayload; prefs: VoicePreferences }[] = [];
  private speaking = false;
  private currentAlert: VoiceAlertPayload | null = null;
  private currentPhrase = '';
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
    this.queue = [];
    if (isNativeAndroidApp()) {
      void stopNativeSpeaking();
    } else if (this.isSpeechSupported()) {
      window.speechSynthesis.cancel();
    }
    this.speaking = false;
    this.currentAlert = null;
    this.currentPhrase = '';
    this.emit();
  }

  private pickVoice(lang: VoiceLanguageCode, preferredURI?: string): SpeechSynthesisVoice | null {
    const voices = this.getAvailableVoices();
    if (!voices.length) return null;

    if (preferredURI) {
      const exact = voices.find((v) => v.voiceURI === preferredURI);
      if (exact) return exact;
    }

    const langPrefix = lang.split('-')[0].toLowerCase();
    return (
      voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix)) ||
      voices.find((v) => v.lang.toLowerCase() === 'en-in') ||
      voices.find((v) => v.lang.toLowerCase().startsWith('en')) ||
      voices[0] ||
      null
    );
  }

  private async processNext() {
    const next = this.queue.shift();
    if (!next) {
      this.speaking = false;
      this.currentAlert = null;
      this.currentPhrase = '';
      this.emit();
      return;
    }

    const { payload, prefs } = next;
    const phrase = buildAnnouncementPhrase(payload, prefs);

    this.speaking = true;
    this.currentAlert = payload;
    this.currentPhrase = phrase;
    this.emit();

    if (isNativeAndroidApp()) {
      if (prefs.voiceVolume > 0) {
        const spokeNatively = await speakNativePayment({
          amount: payload.amount,
          provider: payload.provider || 'UPI',
          payerName: payload.payerName || '',
          language: prefs.language,
          voiceRate: prefs.voiceRate,
          voiceVolume: prefs.voiceVolume,
          announcePayer: prefs.announcePayer,
          announceMethod: prefs.announceMethod,
          playChime: prefs.chimeStyle !== 'none',
        });
        if (!spokeNatively) {
          await this.playChime(prefs.chimeStyle, prefs.voiceVolume, payload.method);
        }
      }
    } else {
      await this.playChime(prefs.chimeStyle, prefs.voiceVolume, payload.method);

      if (!this.speaking) {
        return;
      }

      if (this.isSpeechSupported() && prefs.voiceVolume > 0) {
        await new Promise<void>((resolve) => {
          try {
            window.speechSynthesis.cancel();
            const utterance = new SpeechSynthesisUtterance(phrase);
            utterance.lang = prefs.language;
            utterance.rate = Math.max(0.6, Math.min(1.5, prefs.voiceRate));
            utterance.volume = Math.max(0, Math.min(1, prefs.voiceVolume));
            utterance.pitch = 1.02;

            const voice = this.pickVoice(prefs.language, prefs.voiceURI);
            if (voice) {
              utterance.voice = voice;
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

    if (this.queue.length > 0) {
      await new Promise((r) => window.setTimeout(r, 250));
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
