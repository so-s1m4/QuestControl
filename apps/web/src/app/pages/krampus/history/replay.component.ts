import { Component, OnDestroy, ElementRef, viewChild, effect, afterRenderEffect, computed, inject, signal } from "@angular/core";
import { DatePipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { HttpClient } from "@angular/common/http";
import { RouterLink, ActivatedRoute, Router } from "@angular/router";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { of, exhaustMap, switchMap, catchError, tap, timer, takeWhile } from "rxjs";
import { mechanismLabels, tableLabels } from "../sensor-labels";
import { Moment, Replay, clock } from "./models";
import { Footage, MomentPlayerComponent, views } from "./moment-player.component";
import { PublishComponent } from "./publish.component";

type Game={id:string;started_at:string;booking_time?:string|null};
const names:Record<Moment["kind"],string>={
  manualHint:"Подсказка вручную",hintCorrection:"Исправление счётчика",
  game:"Игра",manual:"Ручная отметка",stage:"Этап",command:"Команда оператора",question:"Команда в эфире",hint:"Подсказка",
  reply:"Ответ",repeat:"Повтор ответа",interrupted:"Воспроизведение не подтверждено",sensor:"Датчики"
};

function sensor(key:string,value:string|number) {
  if(Object.hasOwn(tableLabels,key))return tableLabels[key]+" · "+(value===0?"На месте":"Снят");
  if(Object.hasOwn(mechanismLabels,key)) {
    const [label,off,on]=mechanismLabels[key];
    return label+" · "+(value===1?on:off);
  }
  if(key==="puzzle15")return "Пятнашки · "+(value==="triggered"?"Порог достигнут":"Выше порога");
  if(key==="bearHead")return "Голова медведя · "+(value==="raised"?"Поднята":value==="lowered"?"Опущена":"Между положениями");
  return key+" · "+value;
}

@Component({
  selector:"app-krampus-replay",standalone:true,imports:[FormsModule,RouterLink,DatePipe,PublishComponent,MomentPlayerComponent],
  templateUrl:"./replay.component.html",styleUrl:"./replay.component.css"
})
export class ReplayComponent implements OnDestroy {
  private http=inject(HttpClient);
  private route=inject(ActivatedRoute);
  private router=inject(Router);
  private timer?:ReturnType<typeof setInterval>;
  private previous=0;
  games=signal<Game[]>([]);
  id=signal("");
  data=signal<Replay|null>(null);
  footage=signal<Footage>({door:[],table:[],pending:false});
  videoError=signal(false);
  counts(e:Moment){
    if(e.kind==="hintCorrection")return 0;
    return views.filter(v=>this.footage()[v].some(([a,b])=>a<e.videoSecond+40 && b>e.videoSecond-40)).length;
  }
  loading=signal(true);
  error=signal("");
  team=signal(false);
  position=signal(0);
  playing=signal(false);
  speed=30;
  clock=clock;
  names=names;
  filter=signal("all");
  readonly filters=[["all","Основные"],["hints","Подсказки"],["radio","Рация"],["command","Оператор"],["sensor","Датчики"],["video","Видео"]];
  moments=computed(()=>(this.data()?.events??[]).map(e=>({...e,detail:e.readings ?
    Object.entries(e.readings).map(([k,v])=>sensor(k,v)).join(" · ") : e.label})));
  visible=computed(()=>this.moments().filter(e=>{
    switch(this.filter()){
      case "video":return this.counts(e)>0;
      case "hints":return ["hint","manualHint","hintCorrection"].includes(e.kind);
      case "radio":return ["question","hint","reply","repeat","interrupted"].includes(e.kind);
      case "command":return ["command","manualHint","hintCorrection"].includes(e.kind);
      case "sensor":return e.kind==="sensor";
      default:return e.kind!=="sensor";
    }
  }));
  stages=computed(()=>this.moments().filter(e=>e.kind==="stage"));
  second=computed(()=>Math.floor(this.position()));
  current=computed(()=>this.visible().filter(e=>e.at<=this.second()).at(-1));
  state=computed(()=>{
    const map=new Map<string,string>();
    for(const e of this.moments()){
      if(e.at>this.second())break;
      for(const [k,v] of Object.entries(e.readings||{}))map.set(k,sensor(k,v));
    }
    return [...map.values()];
  });
  private feed=viewChild<ElementRef<HTMLElement>>("feed");
  constructor(){
    effect(cleanup=>{
      const id=this.id(),game=this.data();
      this.videoError.set(false);
      this.footage.set({door:[],table:[],pending:false});
      if(!id||!game)return;
      const sub=timer(0,4000).pipe(
        exhaustMap(()=>this.http.get<Footage>("/api/krampus/sessions/"+id+"/moments")),
        takeWhile(media=>media.pending,true)
      ).subscribe({
        next:m=>{if(Array.isArray(m?.door)&&Array.isArray(m?.table))this.footage.set(m);},
        error:()=>this.videoError.set(true)
      });
      cleanup(()=>sub.unsubscribe());
    });
    afterRenderEffect(()=>{
      const feed=this.feed()?.nativeElement;
      if(!feed || !this.current() || !this.playing())return;
      const item=feed.querySelector<HTMLElement>('[aria-current="true"]');
      if(!item)return;
      const top=item.offsetTop, end=top+item.offsetHeight;
      if(top<feed.scrollTop || end>feed.scrollTop+feed.clientHeight)feed.scrollTop=top-40;
    });
    this.route.queryParamMap.pipe(
      tap(q=>{this.pause();this.error.set("");this.loading.set(true);this.data.set(null);this.position.set(0);
        this.filter.set("all");this.team.set(q.get("team")==="1");}),
      switchMap(q=>this.http.get<Game[]>("/api/krampus/history").pipe(
        switchMap(games=>{
          this.games.set(games);
          const id=q.get("game")||games[0]?.id||"";
          this.id.set(id);
          if(!id)return of(null);
          if(!/^[a-f0-9-]{36}$/i.test(id))throw new Error();
          return this.http.get<Replay>("/api/krampus/sessions/"+id+"/replay");
        }),
        catchError(()=>{this.error.set("Не удалось открыть игру. Проверьте доступ к комнате и статус сессии.");return of(null);})
      )),takeUntilDestroyed()
    ).subscribe(data=>{this.data.set(data);this.loading.set(false);});
  }
  select(id:string){void this.router.navigate(["/krampus/history"],{queryParams:{game:id}});}
  known(){return this.games().some(g=>g.id===this.id());}
  progress(at:number){return 100*at/Math.max(1,this.data()?.duration||0);}
  seek(at:number){this.position.set(at);}
  skip(direction:number){
    const events=this.visible(),pos=this.position();
    const e=direction>0?events.find(e=>e.at>pos):events.filter(e=>e.at<Math.floor(pos)).at(-1);
    this.seek(e?.at??(direction>0?this.data()!.duration:0));
  }
  toggle(){
    if(this.playing()){this.pause();return;}
    const end=this.data()!.duration;
    if(this.position()>=end)this.seek(0);
    this.playing.set(true);
    this.previous=performance.now();
    this.timer=setInterval(()=>{
      const now=performance.now();
      this.seek(Math.min(end,this.position()+(now-this.previous)*this.speed/1000));
      this.previous=now;
      if(this.position()>=end)this.pause();
    },100);
  }
  pause(){clearInterval(this.timer);this.playing.set(false);}
  ngOnDestroy(){this.pause();}
}
