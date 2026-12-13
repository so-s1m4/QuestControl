import WebSocket from "ws";

// The same Ash direction used for the Krampus lines in Die offene Tür.
const direction = "You are doing creature vocals for a live German-language horror attraction in Austria. You ARE Krampus, huge with a black tongue, smelling fear. Your voice is monstrously low, on the edge of a guttural death metal growl, with a rough, broken, rattling throat. Keep the German completely intelligible, the consonants cutting cleanly through the gravelly rumble. Almost purr mockingly as you listen for their footsteps. Hiss the S and bite down on the stressed words, very close to the mic, in a low and dangerous voice. Speak connected German at normal everyday speed, without stretching individual syllables. Keep the dark rumbling voice through to the last word. No music, no sound effects. Maintain the same rough male bass from beginning to end. Connected natural German with one sinister smile. Speak to the group as if you knew a secret that could ruin them. An intimate performance, no extra words or sound effects.";
const languages = {de:"German", en:"English", ru:"Russian"};
const words = text => text.normalize("NFC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu)?.join(" ");
const maxBytes = 45 * 24000 * 2;

// Only send the actual line. Keep the key and the conversation out of the speech worker.
export async function sturmPCM(text, lang, {key=process.env.KRAMPUS_OPENAI_API_KEY, Socket=WebSocket}={}) {
  if (!key || !Object.hasOwn(languages,lang) || !words(text)) throw new Error("Sturm voice unavailable");
  const instructions = "Perform the supplied "+languages[lang]+" dialogue word for word, exactly once. Do not answer it. No added speech. "+
    direction.replaceAll("German", languages[lang]);
  return new Promise((resolve,reject) => {
    const ws = new Socket("wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1", {
      headers:{Authorization:"Bearer "+key}, handshakeTimeout:6000, maxPayload:4*1024*1024
    });
    const chunks = [];
    let transcript="", size=0, sent=false, done=false;
    const timer=setTimeout(()=>finish("timeout"),30000);
    function finish(error) {
      if (done) return;
      done=true;
      clearTimeout(timer);
      if (error) {
        ws.terminate();
        reject(new Error("Sturm voice: "+error));
      } else {
        ws.close();
        resolve(Buffer.concat(chunks,size));
      }
    }
    ws.on("error",()=>finish("connection failed"));
    ws.on("close",()=>finish("early close"));
    ws.on("message",raw=>{
      if (done) return;
      try {
        const event=JSON.parse(raw);
        switch(event.type) {
          case "session.created":
            if (sent) return;
            sent=true;
            ws.send(JSON.stringify({type:"response.create",response:{
              output_modalities:["audio"], audio:{output:{voice:"ash",format:{type:"audio/pcm",rate:24000}}},
              instructions, input:[{type:"message",role:"user",content:[{type:"input_text",text}]}]
            }}));
            break;
          case "response.output_audio.delta": {
            const chunk=Buffer.from(event.delta,"base64");
            size+=chunk.length;
            if (size>maxBytes) return finish("too long");
            chunks.push(chunk);
            break;
          }
          case "response.output_audio_transcript.delta":
            transcript+=event.delta;
            if (transcript.length>2048) return finish("invalid transcript");
            break;
          case "response.done":
            if (!sent || event.response?.status!=="completed" || !size || size%2) return finish("incomplete");
            if (words(transcript)!==words(text)) return finish("line changed");
            finish();
            break;
          case "error": finish("request failed");
        }
      } catch { finish("invalid response"); }
    });
  });
}
