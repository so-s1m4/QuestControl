import {Component,OnDestroy,signal} from "@angular/core";
import {io,Socket} from "socket.io-client";

@Component({standalone:true,template:`
<main><h1>Krampus · {{de()?'Funkgerät':'Рация'}}</h1>
<p>{{de()?'Antworten hört ihr über den Lautsprecher im Raum.':'Ответ оператора прозвучит через колонку комнаты.'}}</p>
@if(!mic()){
<button [disabled]="!online()||busy()" (click)="enable()">{{de()?'Mikrofon aktivieren':'Включить микрофон'}}</button>
}@else{
<button class="talk" [class.active]="speaking()" [disabled]="!online()||busy()"
  (pointerdown)="press($event)" (pointerup)="release()" (pointercancel)="release()" (lostpointercapture)="release()"
  (keydown.space)="key($event)" (keyup.space)="release()" (keydown.enter)="key($event)" (keyup.enter)="release()"
  (contextmenu)="$event.preventDefault()">{{speaking()?(de()?'Sprechen … loslassen zum Senden':'Говорите · отпустите для отправки'):(de()?'Zum Sprechen gedrückt halten':'Удерживайте, чтобы говорить')}}</button>}
<small>{{online()?(listening()?(de()?'Spielleitung hört zu':'Оператор на связи'):(de()?'Funk verbunden · Fragen werden übertragen':'Рация подключена · вопросы передаются оператору')):(de()?'Keine Verbindung':'Нет связи')}}</small>
<p aria-live="polite">{{message()}}</p></main>`,
styles:[`main{margin:12vh auto;max-width:28rem;padding:24px}button{width:100%;padding:20px;border:0;border-radius:12px;background:#4058df;color:white;font-size:18px}.talk{min-height:110px;touch-action:none;user-select:none;-webkit-touch-callout:none}.active{background:#bd3042}small{display:block;margin-top:12px}`],
host:{"(window:blur)":"release()","(window:pagehide)":"release()"}})
export class RadioPhoneComponent implements OnDestroy {
  private params=new URLSearchParams(location.hash.slice(1));
  de=signal(this.params.get("lang")!=="ru");online=signal(false);listening=signal(false);
  mic=signal(false);speaking=signal(false);busy=signal(false);message=signal("");
  private socket?:Socket;private stream?:MediaStream;private audio?:AudioContext;private worklet?:AudioWorkletNode;
  private recorder?:MediaRecorder;private timer?:ReturnType<typeof setTimeout>;
  private closed=false;private ended=false;private pendingFrames:ArrayBuffer[]=[];private authorized=false;
  ngOnInit(){
    const channel=this.params.get("channel");
    if(!channel){this.message.set(this.de()?'QR-Code der Spielleitung scannen.':'Отсканируйте QR-код оператора.');return;}
    const socket=this.socket=io("/krampus-intercom",{transports:["websocket"],auth:{channel}});
    socket.on("ready",state=>{this.de.set(state.language==="de");this.online.set(true);this.message.set("");});
    socket.on("presence",state=>this.listening.set(state.operators>0));
    socket.on("closed",()=>{this.ended=true;this.release();this.disposeMic();this.message.set(this.de()?'Spiel beendet.':'Игра завершена.');});
    socket.on("disconnect",()=>{this.online.set(false);this.listening.set(false);this.release();});
    socket.on("connect_error",error=>{this.online.set(false);if(error.message==="RADIO_CLOSED"){this.ended=true;this.disposeMic();this.message.set(this.de()?'Spiel beendet.':'Игра завершена.');return;}this.message.set(this.de()?'Verbindung wird geprüft …':'Проверяем связь с игровой сессией…');if(!this.closed&&!this.ended&&!socket.active)this.timerReconnect();});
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
        if(!this.speaking()||!this.socket?.connected)return;
        if(this.authorized)this.socket.emit("pcm",e.data);
        else if(this.pendingFrames.length<100)this.pendingFrames.push(e.data);
      };
      this.mic.set(true);this.message.set("");
    }catch{this.disposeMic();this.message.set(this.de()?'Mikrofon konnte nicht aktiviert werden.':'Не удалось включить микрофон.');}
    finally{this.busy.set(false);}
  }
  key(e:Event){e.preventDefault();if(!(e as KeyboardEvent).repeat)this.start();}
  press(e:PointerEvent){if(e.button!==0||!e.isPrimary)return;e.preventDefault();(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);this.start();}
  private start(){
    const socket=this.socket,stream=this.stream;
    if(!socket?.connected||!stream||this.speaking()||this.busy()||this.ended)return;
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
          const response=await fetch("/api/krampus-radio/question",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ticket,data:btoa(data)}),signal:AbortSignal.timeout(35000)});
          if(!response.ok)throw Error();
          this.message.set(this.de()?'Gesendet. Bereit für den nächsten Funkspruch.':'Передано. Можно говорить снова.');
        }catch{if(!this.ended)this.message.set(this.de()?'Übertragung fehlgeschlagen. Bitte erneut versuchen.':'Не удалось передать вопрос. Попробуйте ещё раз.');}
        finally{this.pendingFrames=[];this.authorized=false;this.busy.set(false);}
      };
      this.timer=setTimeout(()=>this.release(),15000);
    }catch{this.release();stream.getAudioTracks()[0].enabled=false;this.message.set(this.de()?'Aufnahme fehlgeschlagen.':'Ошибка записи.');}
  }
  release(){
    if(!this.speaking())return;
    this.speaking.set(false);this.busy.set(true);clearTimeout(this.timer);
    if(this.recorder?.state==="recording")this.recorder.stop();
    this.stream?.getAudioTracks().forEach(t=>t.enabled=false);
  }
  private disposeMic(){this.stream?.getTracks().forEach(t=>t.stop());this.worklet?.disconnect();void this.audio?.close().catch(()=>{});this.mic.set(false);}
  ngOnDestroy(){this.closed=true;clearTimeout(this.retry);this.release();this.socket?.disconnect();this.disposeMic();}
}
