# Krampus voice

The approved German take is `apps/web/src/public/krampus-demo/sockel-leise-de.mp3`. The standard demo plays these exact bytes. Its clean speaker reference was created for QuestControl using Qwen3-TTS VoiceDesign. `krampus-reference.npz` contains the reference speaker embedding and an 81 ms grain from JonCon_Library’s [Monster Growl (CC0)](https://freesound.org/people/JonCon_Library/sounds/481642/).

Prepared recordings also include offline takes synthesized with Qwen3-TTS Base using the same German reference. The reference belongs to this character.

For new lines, Piper supplies pronunciation and phoneme timing. OpenVoice V2 transfers the reference timbre to the lower frequencies. The upper frequencies retain the original articulation. Each hint can include one accent inside a primary-stressed vowel, at −18 dB relative to that vowel. The Frost setting speaks slightly more slowly.

`apps/api/src/krampus-voice.json` defines the cache revision, preview sentences and clarification prompts. Bump the revision when changing the speaker, rendering or mix. Previously approved drafts retain their stored audio.
