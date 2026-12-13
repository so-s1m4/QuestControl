# Krampus voice

## Sturm (default)

The operator and demo share the saved Krampus House voice. The API uses `KRAMPUS_OPENAI_API_KEY` to send just the line and voice instructions to `gpt-realtime-2.1` with Ash. It checks the returned transcript before sending mono 24 kHz PCM to the private speech worker. The worker applies the spoken preset from *Die offene Tür* and returns MP3. The worker needs neither a key nor internet access at runtime.

The three preview files are local, keyed like normal phrases. Update the preview MP3s when changing `sturmVersion` in `apps/api/src/krampus-voice.json`. Check the preview through `/api/krampus-radio/demo/voice/de?voice=sturm`. A failed render produces no audio cache entry. The operator can retry or select a local voice.

## Local voices

The Winter preview is `apps/web/src/public/krampus-demo/sockel-leise-de.mp3`. Its clean speaker reference was created for QuestControl using Qwen3-TTS VoiceDesign. `krampus-reference.npz` contains the reference speaker embedding and an 81 ms grain from JonCon_Library’s [Monster Growl (CC0)](https://freesound.org/people/JonCon_Library/sounds/481642/).

Prepared recordings also include offline takes synthesized with Qwen3-TTS Base using the same German reference. The reference belongs to this character.

For new lines, Piper supplies pronunciation and phoneme timing. OpenVoice V2 transfers the reference timbre to the lower frequencies. The upper frequencies retain the original articulation. Each hint can include one accent inside a primary-stressed vowel, at −18 dB relative to that vowel. The Frost setting speaks slightly more slowly.

`apps/api/src/krampus-voice.json` defines the local cache revision (`version`), preview sentences and clarification prompts. Bump the revision when changing the speaker, rendering or mix. Previously approved drafts retain their stored audio.
