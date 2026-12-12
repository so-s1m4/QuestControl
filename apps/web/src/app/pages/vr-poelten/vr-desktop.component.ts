import {Component,ElementRef,inject,OnDestroy,signal,ViewChild} from "@angular/core";
import {HttpClient} from "@angular/common/http";
import {firstValueFrom,timeout} from "rxjs";
import type RFB from "@novnc/novnc";

@Component({
  selector:"app-vr-desktop",standalone:true,
  template:`
    <dialog #dialog (close)="stop()" aria-labelledby="desktop-title">
      <header>
        <strong id="desktop-title">{{station}} · Рабочий стол</strong>
        <span role="status">{{status()}}</span>
        @if(connected()){
          <button (click)="toggleInput()">{{viewOnly()?'Включить управление':'Только просмотр'}}</button>
        }
        <button (click)="dialog.close()">Отключиться</button>
      </header>
      @if(credentials()){
        <form (submit)="$event.preventDefault();login(username.value,password.value);password.value=''">
          <input #username [hidden]="!needsUser()" placeholder="Имя пользователя VNC" autocomplete="off">
          <input #password type="password" placeholder="Пароль VNC" autocomplete="off" required>
          <button>Подключиться</button>
        </form>
      }
      <div #screen class="viewport"></div>
    </dialog>
  `,
  styles:[`
    dialog{width:96vw;height:92dvh;max-width:96vw;max-height:92dvh;border:1px solid var(--qc-line);border-radius:14px;background:var(--qc-surface);color:var(--qc-ink);padding:0}
    dialog[open]{display:flex;flex-direction:column}dialog::backdrop{background:#000c}
    header,form{display:flex;align-items:center;gap:12px;padding:12px 16px;flex-wrap:wrap}
    span{flex:1;color:var(--qc-muted);font-size:14px}
    button,input{color:inherit;background:var(--qc-control);border:1px solid var(--qc-line);padding:9px 13px;border-radius:9px;font:inherit}
    button{cursor:pointer}.viewport{min-height:0;flex:1;overflow:hidden;background:#101010}
  `]
})
export class VrDesktopComponent implements OnDestroy {
  @ViewChild("dialog") dialog!:ElementRef<HTMLDialogElement>;
  @ViewChild("screen") screen!:ElementRef<HTMLDivElement>;
  private http=inject(HttpClient);
  private client?:RFB;
  private generation=0;
  station="";
  status=signal("");
  connected=signal(false);
  credentials=signal(false);
  needsUser=signal(false);
  viewOnly=signal(false);

  async open(station:string){
    this.stop();
    const generation=this.generation;
    this.station=station;
    this.status.set("Подключаемся…");
    this.dialog.nativeElement.showModal();
    try{
      const [{default:Client},{ticket}]=await Promise.all([
        import("@novnc/novnc"),
        firstValueFrom(this.http.post<{ticket:string}>("/api/vr/sankt-poelten/desktop",{station}).pipe(timeout(7000)))
      ]);
      if(generation!==this.generation)return;
      const url=new URL("/api/vr/sankt-poelten/vnc",location.href);
      url.protocol=location.protocol==="https:"?"wss:":"ws:";
      const client=this.client=new Client(this.screen.nativeElement,url.href,{shared:true,wsProtocols:[ticket]});
      client.scaleViewport=true;
      client.resizeSession=false;
      client.addEventListener("credentialsrequired",event=>{
        if(this.client!==client)return;
        this.needsUser.set((event as CustomEvent).detail.types.includes("username"));
        this.credentials.set(true);
        this.status.set("Станция запрашивает данные VNC");
      });
      client.addEventListener("connect",()=>{
        if(this.client!==client)return;
        this.connected.set(true);
        this.status.set("Мышь и клавиатура включены");
        client.focus();
      });
      client.addEventListener("disconnect",()=>{
        if(this.client!==client)return;
        this.stop();
        this.status.set("Связь закрыта. Для повтора откройте станцию заново.");
      });
    }catch{
      if(generation===this.generation)this.status.set("Не удалось открыть рабочий стол. Проверьте доступ и состояние станции.");
    }
  }
  login(username:string,password:string){
    this.credentials.set(false);
    this.status.set("Проверяем вход…");
    this.client?.sendCredentials({username,password});
  }
  toggleInput(){
    if(!this.client)return;
    this.viewOnly.update(v=>!v);
    this.client.viewOnly=this.viewOnly();
    this.status.set(this.viewOnly()?"Только просмотр":"Мышь и клавиатура включены");
    this.client.focus();
  }
  stop(){
    this.generation++;
    const old=this.client;
    this.client=undefined;
    old?.disconnect();
    this.connected.set(false);
    this.credentials.set(false);
    this.viewOnly.set(false);
  }
  ngOnDestroy(){this.stop();}
}
