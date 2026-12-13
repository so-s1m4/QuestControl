import { readFile } from "node:fs/promises";
import { krampusRoomId } from "./krampus-power.js";

// Bundled recordings have their own namespace and never enter the editable voice_hints table.
export const krampusClips = [
  { id:"krampus-rules", name:"Правила", detail:"Крампус", seconds:40, group:"start" },
  { id:"krampus-legend", name:"Легенда", detail:"Рассказчица → Крампус", seconds:70, group:"start" },
  { id:"krampus-30", name:"30 минут", detail:"Следы на снегу", seconds:7, group:"time" },
  { id:"krampus-15", name:"15 минут", detail:"Хижина", seconds:7, group:"time" },
  { id:"krampus-10", name:"10 минут", detail:"У окна", seconds:6, group:"time" },
  { id:"krampus-05", name:"5 минут", detail:"Три удара", seconds:7, group:"time" },
  { id:"krampus-victory", name:"Победа", detail:"Команда сбежала", seconds:22, group:"end" }
];

export async function readKrampusClip(room, id) {
  if (room !== krampusRoomId) return null;
  const clip = krampusClips.find(item => item.id === id);
  if (!clip) return null;
  const file = clip.id.slice("krampus-".length) + ".mp3";
  const audio = await readFile(new URL("./krampus-clips/" + file, import.meta.url));
  return { id:clip.id, name:clip.name, content_type:"audio/mpeg", file_name:file,
    audio_data:audio, size_bytes:audio.length };
}
