import { readFile } from "node:fs/promises";
import { krampusRoomId } from "./krampus-power.js";

// Keep the original German IDs for existing operators. Every English take has its own
// ID so a preview, a confirmed send and the audit log all refer to the same file.
function cue(key, name, detail, group, seconds, englishSeconds) {
  const id = "krampus-" + key;
  return { id, name, detail, group, seconds, english:{ id:id+"-en", seconds:englishSeconds } };
}

export const krampusClips = [
  cue("rules", "Правила", "Крампус", "start", 40, 36),
  cue("legend", "Легенда", "Рассказчица → Крампус", "start", 70, 66),
  cue("30", "30 минут", "Следы на снегу", "time", 7, 7),
  cue("15", "15 минут", "Хижина", "time", 7, 7),
  cue("10", "10 минут", "У окна", "time", 6, 6),
  cue("05", "5 минут", "Три удара", "time", 7, 7),
  cue("victory", "Победа", "Команда сбежала", "end", 22, 22)
];

export async function readKrampusClip(room, id) {
  if (room !== krampusRoomId) return null;
  const clip = krampusClips.find(item => item.id === id || item.english.id === id);
  if (!clip) return null;
  const file = id.slice("krampus-".length) + ".mp3";
  const audio = await readFile(new URL("./krampus-clips/" + file, import.meta.url));
  return { id, name:clip.name, content_type:"audio/mpeg", file_name:file,
    audio_data:audio, size_bytes:audio.length };
}
