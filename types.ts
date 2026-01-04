
export interface DialogueRound {
  id: string;
  role: string;
  chinese: string;
  english: string;
  isTranslated: boolean;
  score?: number;
  isAudioLoading?: boolean;
  isScoring?: boolean;
  ttsAudio?: string; // Base64 cached TTS audio
  userAudio?: string; // Base64 cached user recording
}

export interface Scenario {
  id: string;
  title: string;
  rounds: DialogueRound[];
  createdAt: number;
}
