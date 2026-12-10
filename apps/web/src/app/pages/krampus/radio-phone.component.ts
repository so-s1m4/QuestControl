import {Component,OnDestroy,signal} from "@angular/core";

@Component({standalone:true,template:`
<main><h1>Krampus · {{de?'Funkgerät':'Рация'}}</h1>
<p>{{operator?(de?'Mikrofon am Spielleiterplatz':'Микрофон устройства оператора'):(de?'Mikrofon dieses Telefons':'Микрофон этого телефона')}}</p>
<button [disabled]="busy()||done()||!ticket()" (click)="toggle()">{{recording()?(de?'Frage beenden':'Закончить вопрос'):(de?'Frage aufnehmen':'Записать вопрос')}}</button>
<p aria-live="polite">{{message()}}</p></main>`,
styles:[`main{margin:12vh auto;max-width:28rem;padding:24px}button{width:100%;padding:20px;border-radius:12px;background:#4058df;color:white;font-size:18px}`]})
export class RadioPhoneComponent implements OnDestroy {
  private params=new URLSearchParams(location.hash.slice(1));
  operator=false;
  de=this.params.get("lang")!=="ru";
  ticket=signal(this.params.get("key")||"");
  private channel=this.params.get("channel");private poll?:ReturnType<typeof setTimeout>;private last="";
  recording=signal(false);busy=signal(false);done=signal(false);message=signal("");
  private rec?:MediaRecorder;private stream?:MediaStream;private timer?:ReturnType<typeof setTimeout>;private closed=false;
  ngOnInit(){if(this.channel)void this.refresh();}
  private async refresh(){
    if(this.closed)return;
    try{
      if(!this.busy()&&!this.recording()){
        const response=await fetch("/api/krampus-radio/channel",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({channel:this.channel})});
        if(response.status===410){this.done.set(true);this.message.set(this.de?'Sitzung beendet.':'Игра завершена.');return;}
        if(!response.ok)throw Error();
        const state=await response.json();this.de=state.language==="de";this.operator=state.microphone==="operator";this.ticket.set(state.ticket||"");
        if(state.ticket&&state.ticket!==this.last){this.done.set(false);this.message.set(this.de?'Bereit für deine Frage.':'Можно записать вопрос.');this.last=state.ticket;}
        if(!state.ticket&&!this.done())this.message.set(this.de?'Warten auf den Spielleiter…':'Ожидаем оператора…');
      }
    }catch{this.ticket.set("");this.message.set(this.de?'Verbindung unterbrochen.':'Связь прервана.');}
    if(!this.closed)this.poll=setTimeout(()=>void this.refresh(),1800);
  }
  async toggle(){
    if(this.recording()){this.rec?.stop();return;}
    this.busy.set(true);
    try{
      this.stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(this.closed){this.release();return;}
      this.rec=new MediaRecorder(this.stream);
      const parts:Blob[]=[];
      this.rec.ondataavailable=e=>parts.push(e.data);
      this.rec.onstop=async()=>{
        this.recording.set(false);this.busy.set(true);this.release();
        if(this.closed)return;
        this.message.set(this.de?'Aufnahme beendet. Wird übertragen…':'Запись закончена. Передача…');
        try{
          const bytes=new Uint8Array(await new Blob(parts).arrayBuffer());
          let binary="";for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.slice(i,i+8192));
          const response=await fetch("/api/krampus-radio/question",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ticket:this.ticket(),data:btoa(binary)})});
          if(!response.ok)throw Error();
          this.done.set(true);this.message.set(this.de?'Frage beim Spielleiter angekommen.':'Вопрос передан оператору.');
        }catch{this.message.set(this.de?'Übertragung fehlgeschlagen. Spielleiter kontaktieren.':'Ошибка передачи. Обратитесь к оператору.');}
        finally{this.busy.set(false);}
      };
      const ready=await fetch("/api/krampus-radio/recording",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ticket:this.ticket()})});
      if(!ready.ok){this.release();this.message.set(this.de?'Anfrage abgelaufen.':'Время записи истекло.');return;}
      if(this.closed){this.release();return;}
      this.rec.start();this.recording.set(true);this.message.set(this.de?'Aufnahme läuft · maximal 15 Sekunden':'Идёт запись · до 15 секунд');
      this.timer=setTimeout(()=>{if(this.rec?.state==="recording")this.rec.stop();},15000);
    }catch{this.release();this.message.set(this.de?'Kein Zugriff auf das Mikrofon.':'Нет доступа к микрофону.');}finally{this.busy.set(false);}
  }
  private release(){clearTimeout(this.timer);this.stream?.getTracks().forEach(t=>t.stop());}
  ngOnDestroy(){this.closed=true;clearTimeout(this.poll);if(this.rec?.state==="recording")this.rec.stop();this.release();}
}
