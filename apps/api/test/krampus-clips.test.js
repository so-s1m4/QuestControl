import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { krampusClips, readKrampusClip } from "../src/krampus-clips.js";
import { krampusRoomId } from "../src/krampus-power.js";

test("the German cues include separate Krampus rules and the narrator-to-Krampus story without rules", async () => {
  assert.deepEqual(krampusClips.map(c => c.id), [
    "krampus-rules","krampus-legend","krampus-30","krampus-15","krampus-10","krampus-05","krampus-victory"
  ]);
  const hashes = {};
  for (const clip of krampusClips) {
    const file = await readKrampusClip(krampusRoomId, clip.id);
    assert.equal(file.content_type, "audio/mpeg");
    assert.equal(file.size_bytes, file.audio_data.length);
    assert.ok(file.size_bytes > 0 && file.size_bytes <= 6_000_000);
    hashes[clip.id] = createHash("sha256").update(file.audio_data).digest("hex");
  }
  assert.equal(new Set(Object.values(hashes)).size, 7);
  // Pin the chosen takes. Other exports have the same names but different speakers.
  assert.equal(hashes["krampus-rules"], "8c9f6720e23be0e7b55d80bc52994c01478892573ecb217ad77f411d729276a2");
  assert.equal(hashes["krampus-legend"], "9a18f5ee4bca8bbcdfd0140fcff12716c818c9fb5f44d2cab59fe4b9aed1258b");
});

test("each English cue resolves to its own MP3 without changing the German default", async () => {
  const hashes = new Set();
  for (const { id, english } of krampusClips) {
    assert.equal(english.id, id+"-en");
    const de = await readKrampusClip(krampusRoomId, id);
    const en = await readKrampusClip(krampusRoomId, english.id);
    assert.equal(en.id, english.id);
    assert.equal(en.content_type, "audio/mpeg");
    assert.equal(en.size_bytes, en.audio_data.length);
    assert.ok(en.size_bytes > 0 && en.size_bytes < 6_000_000);
    assert.equal(en.file_name, de.file_name.replace(".mp3", "-en.mp3"));
    assert.equal(await readKrampusClip("another-room", english.id), null);
    for (const file of [de, en]) hashes.add(createHash("sha256").update(file.audio_data).digest("hex"));
  }
  assert.equal(hashes.size, 14);
});

test("only catalog entries for Krampus House can resolve to built-in files", async () => {
  assert.equal(await readKrampusClip("other-room", "krampus-legend"), null);
  for (const id of ["krampus-rules.mp3", "krampus-../legend", "krampus-20", "legend", "", "krampus-legend-en-en", "krampus-legend-ru"]) {
    assert.equal(await readKrampusClip(krampusRoomId, id), null);
  }
});
