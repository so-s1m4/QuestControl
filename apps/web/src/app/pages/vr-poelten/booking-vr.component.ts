import {Component,computed,effect,inject,input,signal} from "@angular/core";
import {DatePipe} from "@angular/common";
import {HttpClient} from "@angular/common/http";
import {catchError,exhaustMap,of,timer} from "rxjs";
import {VrPoeltenComponent} from "./vr-poelten.component";

export type VrBooking={ref:Record<string,string>;canStart:boolean};
type Entry={groups?:{at:string;stations:string[]}[];nonce:string;game_name:string;mode:string;stations:string[];minutes:number;requested_at:string;status:string;duration_seconds:number|null};
@Component({
  selector:"app-booking-vr",standalone:true,imports:[VrPoeltenComponent,DatePipe],
  template:`
    <section>
      <header>
        <strong>VR · Игры по брони</strong>
        @if(context().canStart){
          <button type="button" class="start-vr" (click)="start()" [disabled]="opening()">
            {{entries().length?'Следующая игра':'Запустить VR'}}
          </button>
        }
        @if(compact()){<button type="button" (click)="expanded.set(!expanded())">История</button>}
      </header>
      @if(message()){<p role="status">{{message()}}</p>}
      @if(show()){
        @if(failed()){<p role="alert">История временно недоступна</p>}
        @for(row of entries();track row.nonce){
          <article [class.live]="row.status==='ACTIVE'">
            <header><b>{{row.game_name}}</b><span>{{row.mode==='paid'?'Платно':row.mode==='trial'?'Trial':'Включено'}}</span></header>
            <div>{{row.requested_at | date:'dd.MM HH:mm' }} · {{row.stations.join(' · ')}}</div>
            <div><strong>{{labels[row.status] || row.status}}</strong> · {{row.status==='FINISHED' && row.duration_seconds!=null?minutes(row.duration_seconds):row.minutes+' мин по плану'}}</div>
            @if((row.groups?.length??0)>1){<details><summary>Изменения состава</summary>
              @for(g of row.groups;track $index){<div>{{g.at|date:"HH:mm:ss"}} · {{g.stations.join(" · ")}}</div>}
            </details>}
          </article>
        }
        <small>Запуск в ARVI не записывает оплату в QuestControl.</small>
      }
      @if(opening()){
        <app-vr-poelten [party]="players()" [repeat]="!!entries().length" [visit]="visit()" (visitClosed)="close($event)" />
      }
    </section>
  `,
  styles:[`
    :host{display:block;min-width:0}section{border:1px solid var(--qc-line);border-radius:12px;padding:14px;margin:12px 0}
    header{display:flex;align-items:center;gap:10px;flex-wrap:wrap}strong{margin-right:auto}
    button{border:1px solid var(--qc-line);border-radius:9px;background:var(--qc-control);color:inherit;cursor:pointer;padding:9px 13px;font:inherit;font-weight:600}
    article{border-top:1px solid var(--qc-line);padding:10px 0;margin-top:10px;line-height:1.55}
    :host{--accent:#11654d}:host-context(.dark-theme){--accent:#80e6bd}
    section{background:var(--qc-surface)}
    article header{justify-content:space-between;margin-bottom:5px;overflow-wrap:anywhere}
    article span{font-size:12px;font-weight:650;padding:3px 8px;background:var(--qc-control);border-radius:7px}
    article strong{color:var(--qc-ink);font-weight:600}
    article.live strong{color:var(--accent)}
    summary{cursor:pointer;padding:7px 0;font-weight:600}
    article div{font-variant-numeric:tabular-nums}
    div,small{color:var(--qc-muted);font-size:13px}small{display:block;margin-top:8px}
  `]
})
export class BookingVrComponent {
  context=input.required<VrBooking>();
  players=input(0);
  title=input.required<string>();
  suggestion=input("");
  compact=input(false);
  expanded=signal(false);
  show=computed(()=>!this.compact()||this.expanded());
  visit=computed(()=>({ref:this.context().ref,title:this.title(),suggestion:this.suggestion()}));
  opening=signal(false);
  message=signal("");
  entries=signal<Entry[]>([]);
  failed=signal(false);
  private refresh=signal(0);
  private http=inject(HttpClient);
  labels:Record<string,string>={ACTIVE:"Идёт игра",FINISHED:"Завершена",ACCEPTED:"ARVI принял запуск",
    INTERRUPTED:"Прервана",PENDING:"Запуск…",UNKNOWN:"Запуск не подтверждён. Проверьте ARVI перед повтором"};
  minutes(seconds:number){return Math.floor(seconds/60)+" мин "+seconds%60+" с";}
  start(){this.message.set("");this.opening.set(true);}
  close(message:string){
    this.opening.set(false);
    this.message.set(message);
    if(message){this.expanded.set(true);this.refresh.update(v=>v+1);}
  }
  constructor(){
    const identity=computed(()=>JSON.stringify(this.context().ref));
    effect(()=>{
      identity();
      this.opening.set(false);this.message.set("");this.entries.set([]);this.expanded.set(false);
    });
    effect(clean=>{
      const params=JSON.parse(identity());
      this.refresh();
      if(!this.show())return;
      const sub=timer(0,10000).pipe(exhaustMap(()=>this.http.get<Entry[]>("/api/vr/sankt-poelten/booking-history",{params:params as Record<string,string>})
        .pipe(catchError(()=>of(null))))).subscribe(rows=>{
          this.failed.set(rows===null);
          if(rows)this.entries.set(rows);
        });
      clean(()=>sub.unsubscribe());
    });
  }
}
