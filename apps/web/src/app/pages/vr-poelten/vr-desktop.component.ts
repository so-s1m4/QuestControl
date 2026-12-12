import {Component,ElementRef,HostListener,inject,OnDestroy,signal,ViewChild} from "@angular/core";
import {HttpClient} from "@angular/common/http";
import {firstValueFrom,timeout} from "rxjs";
import type RFB from "@novnc/novnc";

@Component({
  selector:"app-vr-desktop",standalone:true,
  template:`
    <dialog #dialog (close)="stop()" aria-labelledby="desktop-title">
      <header>
        <strong id="desktop-title">{{station}} · Рабочий стол</strong>
        <span role="status" [class.online]="connected()||panelConnected()">{{status()}}</span>
        @if(connected()){
          <button (click)="toggleInput()">{{viewOnly()?'Включить управление':'Только просмотр'}}</button>
        }
        <button (click)="open(station)">Переподключиться</button>
        <button (click)="dialog.close()">Отключиться</button>
      </header>
      <iframe #panel [hidden]="!native()" title="Рабочий стол ARVI" referrerpolicy="no-referrer"></iframe>
      <div #screen [hidden]="native()" class="viewport"></div>
    </dialog>
  `,
  styles:[`
    dialog{width:96vw;height:92dvh;max-width:96vw;max-height:92dvh;border:1px solid var(--qc-line);border-radius:14px;background:var(--qc-surface);color:var(--qc-ink);padding:0}
    dialog[open]{display:flex;flex-direction:column}dialog::backdrop{background:#000c}
    header{display:flex;align-items:center;gap:12px;padding:12px 16px;flex-wrap:wrap}
    span{flex:1;color:var(--qc-muted);font-size:14px}
    button{color:inherit;background:var(--qc-control);border:1px solid var(--qc-line);padding:9px 13px;border-radius:9px;font:inherit}
    dialog{overflow:hidden;box-shadow:0 20px 70px #0006}
    header{border-bottom:1px solid var(--qc-line);gap:8px}
    strong{font-size:16px;letter-spacing:-.3px}
    span{min-width:145px;margin-left:10px;font-size:13px}
    span:before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--qc-muted);margin-right:7px}
    span.online:before{background:#39bd80}
    button{font-weight:650;font-size:13px;min-height:38px}
    @media(max-width:760px){header{padding:9px;gap:5px}span{flex-basis:100%;margin:2px 0}button{flex:auto;font-size:12px;padding:5px}dialog{height:96dvh;max-height:96dvh}}
    iframe{width:100%;border:0;flex:1;min-height:0}button{cursor:pointer}.viewport{min-height:0;flex:1;overflow:hidden;background:#101010}
  `]
})
export class VrDesktopComponent implements OnDestroy {
  @ViewChild("dialog") dialog!:ElementRef<HTMLDialogElement>;
  @ViewChild("panel") panel!:ElementRef<HTMLIFrameElement>;
  @ViewChild("screen") screen!:ElementRef<HTMLDivElement>;
  private http=inject(HttpClient);
  private client?:RFB;
  private generation=0;
  station="";
  status=signal("");
  connected=signal(false);
  panelConnected=signal(false);
  native=signal(false);
  private waiting?:ReturnType<typeof setTimeout>;
  @HostListener("window:message",["$event"])
  panelEvent(event:MessageEvent){
    if(!this.native()||event.origin!==location.origin||event.source!==this.panel.nativeElement.contentWindow||
       !["quest-vnc-connected","quest-vnc-closed"].includes(event.data))return;
    if(event.data==="quest-vnc-closed"){
      this.stop();
      this.status.set("Соединение VNC закрыто. Откройте станцию заново.");
      return;
    }
    clearTimeout(this.waiting);
    this.panelConnected.set(true);
    this.status.set("VNC подключён");
    this.panel.nativeElement.focus();
  }
  viewOnly=signal(false);

  async open(station:string){
    this.stop();
    const generation=this.generation;
    this.station=station;
    this.status.set("Подключаемся…");
    if(!this.dialog.nativeElement.open)this.dialog.nativeElement.showModal();
    try{
      const [{default:Client},{ticket,panel}]=await Promise.all([
        import("@novnc/novnc"),
        firstValueFrom(this.http.post<{ticket:string;panel:string}>("/api/vr/sankt-poelten/desktop",{station}).pipe(timeout(7000)))
      ]);
      if(generation!==this.generation)return;
      const url=new URL("/api/vr/sankt-poelten/vnc",location.href);
      url.protocol=location.protocol==="https:"?"wss:":"ws:";
      const client=this.client=new Client(this.screen.nativeElement,url.href,{shared:true,wsProtocols:[ticket]});
      client.scaleViewport=true;
      client.resizeSession=false;
      client.addEventListener("credentialsrequired",()=>{
        if(this.client!==client)return;
        this.client=undefined;
        client.disconnect();
        if(!/^[A-Za-z0-9_-]{43}$/.test(panel)){
          this.status.set("Не удалось открыть ARVI. Подключитесь заново.");
          return;
        }
        this.native.set(true);
        this.status.set("Открываем VNC через ARVI…");
        this.panel.nativeElement.src="/api/vr/sankt-poelten/panel/content/79/index?ticket="+panel;
        this.waiting=setTimeout(()=>{
          if(generation===this.generation)this.status.set("Нет подтверждения VNC от "+this.station+". Проверьте вход в ARVI и состояние станции.");
        },20000);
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
        this.status.set("Связь закрыта. Нажмите «Переподключиться».");
      });
    }catch{
      if(generation===this.generation)this.status.set("Не удалось открыть рабочий стол. Проверьте доступ и состояние станции.");
    }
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
    this.panelConnected.set(false);
    clearTimeout(this.waiting);
    if(this.native())this.panel.nativeElement.src="about:blank";
    this.native.set(false);
    this.viewOnly.set(false);
  }
  ngOnDestroy(){this.stop();}
}
