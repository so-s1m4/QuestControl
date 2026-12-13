import {Component,OnDestroy,signal,ViewChild,ElementRef} from "@angular/core";
import {io,Socket} from "socket.io-client";

import {NgTemplateOutlet} from "@angular/common";

@Component({standalone:true,imports:[NgTemplateOutlet],templateUrl:"./radio-phone.component.html",
styleUrl:"./radio-phone.component.css",
host:{"(window:blur)":"release()","(window:pagehide)":"release()"}})
export class RadioPhoneComponent implements OnDestroy {
  private params=new URLSearchParams(location.hash.slice(1));
  readonly demo=!this.params.has("channel") && new URLSearchParams(location.search).get("demo")==="1";
  demoMinutes=0;
  demoSource(source:string){
    if(!this.de())return source;
    return source==="история"?"Gesprächsverlauf":source==="начало игры"?"Spielstart":"Team";
  }
  sent=signal(false);
  playing=signal(false);
  position=signal(0);
  lengthSeconds=signal(0);
  syncClip(clip?:HTMLAudioElement){
    this.playing.set(!!clip&&!clip.paused&&!clip.ended);
    this.position.set(clip?.currentTime||0);
    this.lengthSeconds.set(clip&&Number.isFinite(clip.duration)?clip.duration:0);
  }
  clipTime(){
    const seconds=Math.ceil(Math.max(0,this.lengthSeconds()-this.position()));
    return Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
  }
  audioError(){this.message.set(this.de()?"Audio nicht verfügbar.":"Запись недоступна.");}
  toggleClip(clip:HTMLAudioElement){
    if(clip.paused)void clip.play().catch(()=>this.audioError());
    else clip.pause();
  }
  resetDemo(){this.sent.set(false);this.clip?.nativeElement.pause();this.syncClip();this.lastDemo=null;this.result.set(null);this.message.set("");}
  @ViewChild("clip") clip?:ElementRef<HTMLAudioElement>;
  result=signal<{intent?:string;answerLanguage?:string;insight?:{previousHint?:string;specificity:number;source:string;minutesAtStep:number;remaining:number};audio?:string|null;language?:string|null;text:string;kind:string;answer:string|null}|null>(null);
  demoFallback(kind:string,language?:string|null){
    if(kind==="no-history")return language==="en"?"There is no hint to repeat yet.":language==="de"?"Es gibt noch keinen Hinweis zum Wiederholen.":"Пока нечего повторять.";
    const repeat=kind==="unclear";
    switch(language??(this.de()?"de":"ru")){
      case "en": return repeat?"Please repeat your question.":"Ask the game operator for help. This demo does not contact anyone.";
      case "de": return repeat?"Bitte stelle die Frage noch einmal.":"Hier sollte die Spielleitung übernehmen. Im Demo wird niemand benachrichtigt.";
      default: return repeat?"Повтори вопрос ещё раз.":"Здесь нужен оператор. В демо вызов оператору не отправляется.";
    }
  }
  readonly fullscreenAvailable=Boolean(document.fullscreenEnabled);
  async toggleFullscreen(){
    try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}
    catch{this.message.set(this.de()?"Vollbild ist hier nicht verfügbar.":"Полный экран недоступен.");}
  }
  de=signal(this.params.get("lang")!=="ru");online=signal(false);listening=signal(false);
  mic=signal(false);speaking=signal(false);busy=signal(false);message=signal("");
  private demoFrames:ArrayBuffer[]=[];
  private lastDemo:string|null=null;
  private socket?:Socket;private stream?:MediaStream;private audio?:AudioContext;private worklet?:AudioWorkletNode;
  private recorder?:MediaRecorder;private timer?:ReturnType<typeof setTimeout>;
  private closed=false;private ended=false;private pendingFrames:ArrayBuffer[]=[];private authorized=false;
  ngOnInit(){
    const channel=this.params.get("channel");
    if(this.demo)return;
    if(!channel){this.message.set(this.de()?'QR-Code der Spielleitung scannen.':'Отсканируйте QR-код оператора.');return;}
    const socket=this.socket=io("/krampus-intercom",{transports:["websocket"],auth:{channel}});
    socket.on("ready",state=>{this.de.set(state.language==="de");this.online.set(true);this.message.set("");});
    socket.on("presence",state=>this.listening.set(state.operators>0));
    socket.on("closed",()=>{this.sent.set(false);this.ended=true;this.release();this.disposeMic();this.message.set(this.de()?'Spiel beendet.':'Игра завершена.');});
    socket.on("disconnect",()=>{this.sent.set(false);this.online.set(false);this.listening.set(false);this.release();});
    socket.on("connect_error",error=>{this.sent.set(false);this.online.set(false);if(error.message==="RADIO_CLOSED"){this.ended=true;this.disposeMic();this.message.set(this.de()?'Spiel beendet.':'Игра завершена.');return;}this.message.set(this.de()?'Verbindung wird geprüft …':'Проверяем связь с игровой сессией…');if(!this.closed&&!this.ended&&!socket.active)this.timerReconnect();});
  }
  private retry?:ReturnType<typeof setTimeout>;
  private timerReconnect(){clearTimeout(this.retry);this.retry=setTimeout(()=>{if(!this.closed&&!this.ended)this.socket?.connect();},4000);}
  async enable(){
    if(this.busy())return;this.busy.set(true);
    try{
      const ctx=this.audio=new AudioContext({sampleRate:16000});await ctx.resume();
      const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});
      if(this.closed||this.ended){stream.getTracks().forEach(t=>t.stop());return;}
      this.stream=stream;stream.getAudioTracks()[0].enabled=false;
      await ctx.audioWorklet.addModule("/krampus-pcm.js");
      const worklet=this.worklet=new AudioWorkletNode(ctx,"krampus-microphone");
      ctx.createMediaStreamSource(stream).connect(worklet);
      worklet.connect(ctx.destination); // The processor writes no output samples.
      worklet.port.onmessage=e=>{
        if(!this.speaking())return;
        if(this.demo){
          if(this.demoFrames.length<469)this.demoFrames.push(e.data);
          return;
        }
        if(!this.socket?.connected)return;
        if(this.authorized)this.socket.emit("pcm",e.data);
        else if(this.pendingFrames.length<100)this.pendingFrames.push(e.data);
      };
      this.mic.set(true);this.message.set("");
    }catch{this.disposeMic();this.message.set(this.de()?'Mikrofon konnte nicht aktiviert werden.':'Не удалось включить микрофон.');}
    finally{this.busy.set(false);}
  }
  key(e:Event){e.preventDefault();if(!(e as KeyboardEvent).repeat)this.start();}
  press(e:PointerEvent){if(e.button!==0||!e.isPrimary)return;e.preventDefault();(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);this.start();}
  private pressedAt=0;
  private duration=0;
  private start(){
    const socket=this.socket,stream=this.stream;
    if(!stream||this.speaking()||this.busy()||this.ended)return;
    this.sent.set(false);
    this.pressedAt=performance.now();
    if(this.demo){
      this.clip?.nativeElement.pause();
      this.demoFrames=[];this.message.set("");
      void this.audio?.resume().catch(()=>{});
      stream.getAudioTracks()[0].enabled=true;this.speaking.set(true);
      this.timer=setTimeout(()=>this.release(),15000);return;
    }
    if(!socket?.connected)return;
    const chunks:Blob[]=[];this.pendingFrames=[];this.authorized=false;
    try{
      const rec=this.recorder=new MediaRecorder(stream);
      stream.getAudioTracks()[0].enabled=true;void this.audio?.resume().catch(()=>{});
      rec.ondataavailable=e=>chunks.push(e.data);rec.start();this.speaking.set(true);this.message.set("");
      const grant=socket.timeout(4000).emitWithAck("transmit").then((reply:{ticket?:string})=>{
        if(!reply?.ticket||!socket.connected)throw Error();
        this.authorized=true;
        for(const frame of this.pendingFrames)socket.emit("pcm",frame);
        this.pendingFrames=[];return reply.ticket;
      }).catch(()=>{this.release();return "";});
      rec.onstop=async()=>{
        try{
          const ticket=await grant;
          if(!ticket||this.closed||this.ended)throw Error();
          socket.emit("end");
          const bytes=new Uint8Array(await new Blob(chunks).arrayBuffer());
          let data="";for(let i=0;i<bytes.length;i+=8192)data+=String.fromCharCode(...bytes.slice(i,i+8192));
          const response=await fetch("/api/krampus-radio/question",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ticket,cancel:this.duration<250,data:this.duration<250?"":btoa(data)}),signal:AbortSignal.timeout(120000)});
          if(!response.ok)throw Error();
          const receipt=await response.json();
          if(this.closed||this.ended||!this.online())return;
          if(receipt.ok!==true)throw Error();
          if(receipt.ignored||this.duration<250){
            if(this.duration>=250)this.message.set(this.de()?"Bitte noch einmal sprechen.":"Повторите вопрос.");
            return;
          }
          this.sent.set(true);
        }catch{if(!this.ended)this.message.set(this.de()?'Übertragung fehlgeschlagen. Bitte erneut versuchen.':'Не удалось передать вопрос. Попробуйте ещё раз.');}
        finally{this.pendingFrames=[];this.authorized=false;this.busy.set(false);}
      };
      this.timer=setTimeout(()=>this.release(),15000);
    }catch{this.release();stream.getAudioTracks()[0].enabled=false;this.message.set(this.de()?'Aufnahme fehlgeschlagen.':'Ошибка записи.');}
  }
  private async processDemo(chunks:ArrayBuffer[]){
    try{
      if(this.closed)return;
      if(this.duration<250||!chunks.length)return;
      const bytes=new Uint8Array(await new Blob(chunks).arrayBuffer());
      let data="";
      for(let i=0;i<bytes.length;i+=8192)data+=String.fromCharCode(...bytes.subarray(i,i+8192));
      const previous=this.lastDemo;
      const response=await fetch("/api/krampus-radio/demo/question",{method:"POST",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({data:btoa(data),previous,minutes:this.demoMinutes||undefined}),
        signal:AbortSignal.timeout(120000)});
      if(!response.ok)throw Error();
      const reply=await response.json();
      if(reply.kind==="unclear"&&this.result()?.answer){
        this.message.set(this.de()?"Bitte noch einmal sprechen.":"Повторите вопрос.");
        return;
      }
      this.lastDemo=reply.context??null;
      const player=this.clip?.nativeElement;
      const sameClip=reply.audio&&reply.audio===this.result()?.audio;
      if(!sameClip)this.syncClip();
      this.result.set(reply);
      this.sent.set(reply.kind==="hint"&&!!reply.answer);
      if(reply.intent==="repeat"&&player&&sameClip){
        player.currentTime=0;
        void player.play().catch(()=>this.message.set(this.de()?"Zum Anhören auf Play tippen.":"Нажмите на воспроизведение."));
      }
    }catch{this.message.set(this.de()?"Spracherkennung nicht erreichbar. Bitte erneut versuchen.":"Распознавание недоступно. Попробуйте ещё раз.");}
    finally{this.busy.set(false);}
  }
  release(){
    if(!this.speaking())return;
    this.duration=performance.now()-this.pressedAt;
    this.speaking.set(false);clearTimeout(this.timer);
    this.busy.set(true);
    if(this.demo){
      this.stream?.getAudioTracks().forEach(t=>t.enabled=false);
      void this.processDemo(this.demoFrames);this.demoFrames=[];return;
    }
    if(this.recorder?.state==="recording")this.recorder.stop();
    this.stream?.getAudioTracks().forEach(t=>t.enabled=false);
  }
  private disposeMic(){this.stream?.getTracks().forEach(t=>t.stop());this.worklet?.disconnect();void this.audio?.close().catch(()=>{});this.mic.set(false);}
  ngOnDestroy(){this.closed=true;clearTimeout(this.retry);this.release();this.socket?.disconnect();this.disposeMic();}
}
