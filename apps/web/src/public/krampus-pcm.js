// The AudioContext resamples the microphone to 16 kHz. Send 32 ms frames.
class KrampusMicrophone extends AudioWorkletProcessor {
  constructor(){super();this.frame=new Int16Array(512);this.used=0;}
  process(inputs){
    const mono=inputs[0]?.[0];
    if(mono)for(const sample of mono){
      this.frame[this.used++]=Math.round(Math.max(-1,Math.min(1,sample))*32767);
      if(this.used===this.frame.length){
        this.port.postMessage(this.frame.buffer,[this.frame.buffer]);
        this.frame=new Int16Array(512);this.used=0;
      }
    }
    return true;
  }
}
registerProcessor("krampus-microphone",KrampusMicrophone);
