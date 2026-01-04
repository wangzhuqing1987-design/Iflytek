
import React, { useState, useEffect, useRef } from 'react';
import { DialogueRound, Scenario } from './types';
import * as gemini from './services/geminiService';
import * as audioUtils from './services/audioUtils';

const App: React.FC = () => {
  // Load initial state from localStorage
  const [scenarios, setScenarios] = useState<Scenario[]>(() => {
    const saved = localStorage.getItem('fluent_scenarios');
    return saved ? JSON.parse(saved) : [];
  });
  
  const [activeId, setActiveId] = useState<string | null>(null);
  const [inputText, setInputText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isRecording, setIsRecording] = useState<string | null>(null); // roundId
  
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);

  // Sync with localStorage
  useEffect(() => {
    localStorage.setItem('fluent_scenarios', JSON.stringify(scenarios));
  }, [scenarios]);

  // Initialize AudioContext on first interaction
  const initAudio = () => {
    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
    }
    if (audioContextRef.current.state === 'suspended') {
      audioContextRef.current.resume();
    }
  };

  const activeScenario = scenarios.find(s => s.id === activeId);

  const handleGenerate = async () => {
    if (!inputText.trim()) return;
    setIsLoading(true);
    initAudio();
    try {
      const rounds = await gemini.generateConversation(inputText);
      const newScenario: Scenario = {
        id: `scenario-${Date.now()}`,
        title: inputText,
        rounds,
        createdAt: Date.now()
      };
      setScenarios(prev => [newScenario, ...prev]);
      setActiveId(newScenario.id);
      setInputText('');
    } catch (error) {
      console.error("Generation failed:", error);
      alert("Failed to generate conversation. Please try again.");
    } finally {
      setIsLoading(false);
    }
  };

  const toggleTranslation = (roundId: string) => {
    setScenarios(prev => prev.map(s => {
      if (s.id === activeId) {
        return {
          ...s,
          rounds: s.rounds.map(r => r.id === roundId ? { ...r, isTranslated: !r.isTranslated } : r)
        };
      }
      return s;
    }));
  };

  const playBase64Audio = async (base64: string, isNativeFormat: boolean = false) => {
    initAudio();
    const ctx = audioContextRef.current!;
    const bytes = audioUtils.decode(base64);

    try {
      let buffer: AudioBuffer;
      if (isNativeFormat) {
        // For standard formats like webm/opus (user recordings)
        buffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
      } else {
        // For raw PCM from Gemini TTS
        buffer = await audioUtils.decodeAudioData(bytes, ctx, 24000, 1);
      }
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start();
    } catch (e) {
      console.error("Playback failed", e);
    }
  };

  const playPronunciation = async (roundId: string, text: string) => {
    const round = activeScenario?.rounds.find(r => r.id === roundId);
    if (!round) return;

    // 1. If we have cached audio, play it directly
    if (round.ttsAudio) {
      playBase64Audio(round.ttsAudio, false);
      return;
    }

    // 2. Otherwise fetch from API
    setScenarios(prev => prev.map(s => s.id === activeId ? {
      ...s, rounds: s.rounds.map(r => r.id === roundId ? { ...r, isAudioLoading: true } : r)
    } : s));

    try {
      const base64 = await gemini.generateSpeech(text);
      // Cache the audio in state (and thus localStorage)
      setScenarios(prev => prev.map(s => s.id === activeId ? {
        ...s, rounds: s.rounds.map(r => r.id === roundId ? { ...r, ttsAudio: base64 } : r)
      } : s));
      
      playBase64Audio(base64, false);
    } catch (error) {
      console.error("Audio generation failed:", error);
    } finally {
      setScenarios(prev => prev.map(s => s.id === activeId ? {
        ...s, rounds: s.rounds.map(r => r.id === roundId ? { ...r, isAudioLoading: false } : r)
      } : s));
    }
  };

  const playUserRecording = (roundId: string) => {
    const round = activeScenario?.rounds.find(r => r.id === roundId);
    if (round?.userAudio) {
      playBase64Audio(round.userAudio, true);
    }
  };

  const startRecording = async (roundId: string) => {
    initAudio();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm;codecs=opus' });
        const base64 = await audioUtils.blobToBase64(audioBlob);
        
        // Save user recording and trigger evaluation
        setScenarios(prev => prev.map(s => s.id === activeId ? {
          ...s, rounds: s.rounds.map(r => r.id === roundId ? { ...r, userAudio: base64 } : r)
        } : s));

        const round = activeScenario?.rounds.find(r => r.id === roundId);
        if (round) {
          evaluate(roundId, round.english, base64);
        }
        
        stream.getTracks().forEach(track => track.stop());
      };

      recorder.start();
      setIsRecording(roundId);
    } catch (err) {
      console.error("Could not start recording", err);
      alert("Please allow microphone access to practice pronunciation.");
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
      setIsRecording(null);
    }
  };

  const evaluate = async (roundId: string, expectedText: string, base64: string) => {
    setScenarios(prev => prev.map(s => s.id === activeId ? {
      ...s, rounds: s.rounds.map(r => r.id === roundId ? { ...r, isScoring: true } : r)
    } : s));

    try {
      const score = await gemini.evaluatePronunciation(expectedText, base64);
      setScenarios(prev => prev.map(s => s.id === activeId ? {
        ...s, rounds: s.rounds.map(r => r.id === roundId ? { ...r, score, isScoring: false } : r)
      } : s));
    } catch (err) {
      console.error("Evaluation failed", err);
      setScenarios(prev => prev.map(s => s.id === activeId ? {
        ...s, rounds: s.rounds.map(r => r.id === roundId ? { ...r, isScoring: false } : r)
      } : s));
    }
  };

  const deleteScenario = (id: string) => {
    setScenarios(prev => prev.filter(s => s.id !== id));
    if (activeId === id) setActiveId(null);
  };

  return (
    <div className="flex h-screen bg-slate-50">
      {/* Sidebar */}
      <div className="w-80 flex-shrink-0 bg-white border-r border-slate-200 flex flex-col shadow-sm">
        <div className="p-6 border-b border-slate-100">
          <h1 className="text-2xl font-bold text-indigo-600 tracking-tight">FluentScene</h1>
          <p className="text-sm text-slate-500 mt-1">AI Language Coach</p>
        </div>
        
        <div className="flex-1 overflow-y-auto custom-scrollbar p-4 space-y-2">
          {scenarios.length === 0 ? (
            <div className="text-center py-12 text-slate-400">
              <p className="text-sm">No scenarios generated yet.</p>
            </div>
          ) : (
            scenarios.map(s => (
              <div 
                key={s.id}
                onClick={() => setActiveId(s.id)}
                className={`group flex items-center justify-between p-3 rounded-xl cursor-pointer transition-all duration-200 ${
                  activeId === s.id 
                    ? 'bg-indigo-50 border-indigo-100 text-indigo-700 shadow-sm' 
                    : 'hover:bg-slate-50 text-slate-600 border-transparent'
                } border`}
              >
                <div className="truncate flex-1 font-medium text-sm">
                  {s.title}
                </div>
                <button 
                  onClick={(e) => { e.stopPropagation(); deleteScenario(s.id); }}
                  className="opacity-0 group-hover:opacity-100 p-1.5 rounded-lg hover:bg-rose-50 hover:text-rose-600 transition-all text-slate-400"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                </button>
              </div>
            ))
          )}
        </div>

        {activeId && (
          <div className="p-4 bg-slate-50 border-t border-slate-200">
             <button 
                onClick={() => deleteScenario(activeId)}
                className="w-full py-2.5 px-4 bg-white border border-rose-200 text-rose-600 font-medium rounded-xl hover:bg-rose-50 transition-colors flex items-center justify-center gap-2 shadow-sm"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
                Delete Current Scene
              </button>
          </div>
        )}
      </div>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Header/Input */}
        <div className="bg-white border-b border-slate-200 p-6 shadow-sm sticky top-0 z-10">
          <div className="max-w-4xl mx-auto flex gap-3">
            <div className="relative flex-1">
              <input 
                type="text" 
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder="Enter a scene (e.g., Ordering coffee in Seattle...)"
                className="w-full px-5 py-3.5 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-all outline-none text-slate-700 font-medium"
                onKeyDown={(e) => e.key === 'Enter' && handleGenerate()}
              />
            </div>
            <button 
              onClick={handleGenerate}
              disabled={isLoading || !inputText.trim()}
              className="px-8 py-3.5 bg-indigo-600 text-white font-semibold rounded-2xl hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-lg shadow-indigo-200 flex items-center gap-2"
            >
              {isLoading ? (
                <>
                  <svg className="animate-spin h-5 w-5 text-white" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                  Generating...
                </>
              ) : (
                <>
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z" />
                  </svg>
                  Generate Dialogue
                </>
              )}
            </button>
          </div>
        </div>

        {/* Conversation Area */}
        <div className="flex-1 overflow-y-auto custom-scrollbar bg-slate-50">
          <div className="max-w-4xl mx-auto p-6 space-y-8">
            {!activeScenario ? (
              <div className="flex flex-col items-center justify-center h-full text-slate-400 py-32">
                <div className="bg-white p-8 rounded-3xl shadow-sm border border-slate-100 flex flex-col items-center max-w-sm text-center">
                  <div className="w-16 h-16 bg-indigo-50 rounded-2xl flex items-center justify-center text-indigo-600 mb-6">
                    <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
                    </svg>
                  </div>
                  <h3 className="text-lg font-semibold text-slate-800 mb-2">Immersive Practice</h3>
                  <p className="text-sm">Describe any situation to generate a professional dialogue for practice.</p>
                </div>
              </div>
            ) : (
              activeScenario.rounds.map((round, idx) => (
                <div key={round.id} className="group animate-in fade-in slide-in-from-bottom-4 duration-500">
                   {/* Round Header */}
                  <div className="flex items-center gap-3 mb-3">
                    <div className="w-8 h-8 rounded-full bg-slate-200 flex items-center justify-center text-[10px] font-bold text-slate-600">
                      {idx + 1}
                    </div>
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                      {round.role}
                    </span>
                  </div>

                  {/* Main Bubble */}
                  <div className="bg-white rounded-3xl p-6 shadow-sm border border-slate-100 relative group-hover:shadow-md transition-all">
                    <p className="text-lg text-slate-800 font-medium leading-relaxed mb-4">
                      {round.chinese}
                    </p>

                    <div className="flex flex-wrap items-center gap-2">
                      <button 
                        onClick={() => toggleTranslation(round.id)}
                        className={`px-4 py-2 rounded-xl text-sm font-semibold transition-all flex items-center gap-2 ${
                          round.isTranslated 
                          ? 'bg-slate-100 text-slate-600' 
                          : 'bg-indigo-50 text-indigo-600 hover:bg-indigo-100'
                        }`}
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 5h12M9 3v2m1.048 9.5A18.022 18.022 0 016.412 9m6.088 9h7M11 21l5-10 5 10M12.751 5C11.783 10.77 8.07 15.61 3 18.129" />
                        </svg>
                        {round.isTranslated ? 'Hide English' : 'Translate'}
                      </button>

                      {round.isTranslated && (
                        <div className="flex items-center gap-2 ml-auto">
                          {/* Pronunciation (TTS) */}
                          <button 
                            onClick={() => playPronunciation(round.id, round.english)}
                            disabled={round.isAudioLoading}
                            className={`p-2.5 rounded-xl transition-all disabled:opacity-50 ${
                              round.ttsAudio 
                                ? 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm' 
                                : 'bg-slate-50 text-slate-600 hover:bg-indigo-600 hover:text-white'
                            }`}
                            title={round.ttsAudio ? "Play Cached Audio" : "Play Pronunciation"}
                          >
                            {round.isAudioLoading ? (
                               <svg className="animate-spin h-5 w-5" fill="none" viewBox="0 0 24 24">
                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                              </svg>
                            ) : (
                              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
                              </svg>
                            )}
                          </button>

                          {/* Recording Button (Repeat) */}
                          <button 
                            onMouseDown={() => startRecording(round.id)}
                            onMouseUp={stopRecording}
                            onMouseLeave={stopRecording}
                            className={`p-2.5 rounded-xl transition-all flex items-center gap-2 ${
                              isRecording === round.id 
                              ? 'bg-rose-500 text-white animate-pulse' 
                              : 'bg-slate-50 text-slate-600 hover:bg-emerald-600 hover:text-white'
                            }`}
                            title="Hold to record your voice"
                          >
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
                            </svg>
                            {isRecording === round.id && <span className="text-xs font-bold pr-1">Recording...</span>}
                          </button>

                          {/* Play Your Recording Button (NEW) */}
                          {round.userAudio && (
                            <button 
                              onClick={() => playUserRecording(round.id)}
                              className="p-2.5 rounded-xl bg-emerald-50 text-emerald-600 hover:bg-emerald-600 hover:text-white transition-all shadow-sm flex items-center gap-1"
                              title="Listen to your recording"
                            >
                              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                              </svg>
                            </button>
                          )}

                          {/* Score Display */}
                          {(round.score !== undefined || round.isScoring) && (
                            <div className={`px-4 py-2 rounded-xl text-sm font-bold flex items-center gap-2 ${
                              round.isScoring ? 'bg-slate-100 text-slate-400' : 
                              (round.score || 0) > 85 ? 'bg-emerald-50 text-emerald-600' :
                              (round.score || 0) > 60 ? 'bg-amber-50 text-amber-600' : 'bg-rose-50 text-rose-600'
                            }`}>
                              {round.isScoring ? (
                                <>
                                  <svg className="animate-spin h-3 w-3" fill="none" viewBox="0 0 24 24">
                                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                  </svg>
                                  AI Evaluating...
                                </>
                              ) : (
                                `Score: ${round.score}`
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Translation Content */}
                    {round.isTranslated && (
                      <div className="mt-5 pt-5 border-t border-slate-50">
                        <p className="text-xl text-indigo-700 font-bold tracking-tight animate-in fade-in slide-in-from-top-2">
                          {round.english}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
            {/* End of content spacing */}
            <div className="h-24"></div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default App;
