import { Component, effect, inject, input, signal } from "@angular/core";
import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { catchError, exhaustMap, of, timer } from "rxjs";

type Feed={online:boolean;buffer:number};
type Status={enabled:boolean;problem:string|null;door:Feed;table:Feed};

@Component({
  selector:"app-krampus-moment-button",standalone:true,
  template:`
    <div class="row">
      <button (click)="save()" [disabled]="!available() || sending()">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
          <rect x="2" y="5" width="13" height="14" rx="3"/><path d="M15 10l6-4v12l-6-4M5 12h7M8.5 8.5v7"/>
        </svg>
        {{sending()?'Ставим отметку…':'Сохранить момент'}}
      </button>
      @if(status();as s){
        @if(!s.enabled){<span>Запись отключена на сервере</span>}
        @else if(s.problem==='space'){<span>Запись остановлена · мало места</span>}
        @else if(s.problem==='recorder'){<span>Ошибка записи · переподключение</span>}
        @else{
          <span [class.on]="s.door.online">Gitter · {{describe(s.door)}}</span>
          <span [class.on]="s.table.online">Bear · {{describe(s.table)}}</span>
        }
      }@else{<span>{{failed()?'Статус записи недоступен':'Проверяем камеры…'}}</span>}
    </div>
    @if(message()){<div class="reply" role="status">{{message()}}</div>}
  `,
  styles:[`
    :host{display:block;border-top:1px solid var(--qc-line);padding:10px 20px}
    .row,button,span{display:flex;align-items:center;gap:8px}
    .row{flex-wrap:wrap;gap:10px 18px}
    button{min-height:40px;padding:8px 14px;border:1px solid var(--qc-line);border-radius:11px;font-weight:650;cursor:pointer}
    svg{width:18px;height:18px}
    button:disabled{opacity:.55;cursor:default}
    span,.reply{font-size:13px;color:var(--qc-muted)}
    span:before{content:"";width:7px;height:7px;border-radius:50%;background:#c08532}
    span.on:before{background:#3bad7c}
    .reply{padding-top:6px;color:var(--qc-ink)}
    @media(max-width:620px){:host{padding:9px 12px}.row{gap:7px 12px}button{width:100%;justify-content:center}span{font-size:12px}}
  `]
})
export class MomentButtonComponent {
  id=input.required<string>();
  private http=inject(HttpClient);
  status=signal<Status|null>(null);
  sending=signal(false);
  message=signal("");
  failed=signal(false);
  constructor(){
    effect(cleanup=>{
      const url=this.endpoint();
      this.status.set(null);this.message.set("");this.failed.set(false);
      const sub=timer(0,3000).pipe(exhaustMap(()=>this.http.get<Status>(url,{timeout:6000}).pipe(catchError(()=>of(null))))).subscribe(s=>{
        this.status.set(s);this.failed.set(!s);
      });
      cleanup(()=>sub.unsubscribe());
    });
  }
  endpoint(){return "/api/krampus/sessions/"+this.id()+"/moments";}
  describe(s:Feed){return !s.online?"нет видео":s.buffer>=40?"буфер готов":s.buffer+" из 40 с";}
  available(){const s=this.status();return s?.enabled && (s.door.online||s.table.online);}
  save(){
    if(!this.available()||this.sending())return;
    const url=this.endpoint();
    this.sending.set(true);this.message.set("");
    this.http.post<{at:string}>(url,{},{timeout:10000}).subscribe({
      next:r=>{
        this.sending.set(false);
        if(url===this.endpoint())this.message.set("Отметка в "+new Date(r.at).toLocaleTimeString("ru-RU")+". Записываем ещё 40 секунд с доступных камер.");
      },
      error:(e:HttpErrorResponse)=>{
        this.sending.set(false);
        if(url===this.endpoint())this.message.set(e.status===409?"Игра уже завершена.":"Не удалось подтвердить отметку. Проверьте подключение камер.");
      }
    });
  }
}
