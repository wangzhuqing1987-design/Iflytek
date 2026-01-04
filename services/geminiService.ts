
import { GoogleGenAI, Type, Modality } from "@google/genai";
import { DialogueRound } from "../types";

const ai = new GoogleGenAI({ apiKey: process.env.API_KEY || '' });

export const generateConversation = async (prompt: string): Promise<DialogueRound[]> => {
  const response = await ai.models.generateContent({
    model: "gemini-3-flash-preview",
    contents: `Generate a detailed English-Chinese conversation for the following scenario: "${prompt}". 
    Create exactly 20 rounds of dialogue. Each round should include a speaker name, the Chinese line, and the English translation.`,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            role: { type: Type.STRING },
            chinese: { type: Type.STRING },
            english: { type: Type.STRING }
          },
          required: ["role", "chinese", "english"]
        }
      }
    }
  });

  const rawData = JSON.parse(response.text);
  return rawData.map((item: any, index: number) => ({
    ...item,
    id: `round-${Date.now()}-${index}`,
    isTranslated: false
  }));
};

export const generateSpeech = async (text: string): Promise<string> => {
  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash-preview-tts",
    contents: [{ parts: [{ text: `Say clearly: ${text}` }] }],
    config: {
      responseModalities: [Modality.AUDIO],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: 'Kore' },
        },
      },
    },
  });

  const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!base64Audio) throw new Error("No audio data returned");
  return base64Audio;
};

export const evaluatePronunciation = async (expectedText: string, audioBase64: string): Promise<number> => {
  const response = await ai.models.generateContent({
    model: "gemini-3-pro-preview",
    contents: {
      parts: [
        { text: `Evaluate the pronunciation of this audio clip against the following text: "${expectedText}". Provide a single integer score from 0 to 100 based on accuracy, fluency, and pronunciation quality.` },
        { inlineData: { mimeType: 'audio/webm;codecs=opus', data: audioBase64 } }
      ]
    },
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          score: { type: Type.INTEGER }
        },
        required: ["score"]
      }
    }
  });

  const result = JSON.parse(response.text);
  return result.score;
};
