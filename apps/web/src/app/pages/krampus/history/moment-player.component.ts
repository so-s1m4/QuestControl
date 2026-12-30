import { afterNextRender, Injector, Component, ElementRef, OnDestroy, inject, input, output, viewChild, viewChildren, signal } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { Subscription } from "rxjs";
import { ClipTrimComponent } from "./clip-trim.component";
import { Clip,Moment,clock } from "./models";

type View="door"|"table";
type Span=[number,number];
export type Footage=Record<View,Span[]> & {pending:boolean};
export const views:View[]=["door","table"];
export type Piece={from:number;to:number;url?:string;failed?:boolean;ready?:boolean};
const radius=40;
const offset=(value:number)=>(value<0?"−":value>0?"+":"")+clock(Math.abs(value));

@Component({
  selector:"app-krampus-moment-player",standalone:true,imports:[ClipTrimComponent],
  template:`
    <dialog #dialog [class.trim]="videoWindow()" [attr.aria-label]="videoWindow()?'Обрезка видео':'Видео события'" (close)="reset()">
      @if(event();as e){
        <header><div><small>KRAMPUS HOUSE · {{clock(e.at)}}</small><h3>{{e.label}}</h3></div>
          <button type="button" (click)="dialog.close()" aria-label="Закрыть видео">✕</button>
        </header>
        <div class="angles">
          @for(view of views;track view){
            <figure>
              <figcaption>{{view==='door'?'Gitter':'Bear'}} <small>{{summary(view)}}</small></figcaption>
              <div class="film">
                <video #screen muted playsinline preload="auto" [hidden]="!active(view)?.url || active(view)?.failed"
                  (error)="mediaError(view,screen)" (loadedmetadata)="sync()" (loadeddata)="loaded(view,screen)" (canplay)="sync()"></video>
                @if(!active(view)){<span>Нет записи в этот момент</span>}
                @else if(active(view)?.failed){<span>Видео недоступно</span>}
                @else if(!active(view)?.url){<span>Загружаем видео…</span>}
              </div>
            </figure>
          }
        </div>
        @if(videoWindow();as bounds){
          <app-clip-trim [pieces]="pieces()" [second]="e.videoSecond" [start]="bounds[0]"
            [clips]="clips()" [original]="original()" [playing]="playing()" [position]="pos()"
            (move)="pause();seek($event)" (play)="toggle($event.from,$event.to)"
            (picked)="picked.emit($event);dialog.close()"/>
        }@else{
        <div class="rail">
          <div class="labels"><span>−00:40</span><button type="button" (click)="seek(0)">К событию</button><span>+00:40</span></div>
          @for(view of views;track view){
            <div class="strip">
              @for(part of pieces()[view];track part.from){
                <i [style.left.%]="(part.from+40)*1.25" [style.width.%]="(part.to-part.from)*1.25" [class.failed]="part.failed"></i>
              }
            </div>
          }
          <input type="range" min="-40" max="40" step="0.1" [value]="pos()" aria-label="Секунды от события"
            (input)="seek(+$any($event.target).value)">
        </div>
        <footer>
          <button type="button" (click)="toggle()">{{playing()?'Ⅱ Пауза':'▶ Смотреть'}}</button>
          <strong>{{offset(pos())}}</strong>
          <small>Без звука · {{footage().pending?'Идёт запись, откройте позже для полной версии':'Время от события'}}</small>
        </footer>
        }
      }
    </dialog>
  `,
  styles:[`
    dialog{background:var(--qc-surface);color:var(--qc-ink);border:1px solid var(--qc-line);padding:20px;border-radius:20px;width:min(1120px,96vw);max-height:94dvh;overflow:auto}
    dialog::backdrop{background:#0b0a0cd9}
    header,footer,.labels,figcaption{display:flex;align-items:center;justify-content:space-between;gap:12px}
    h3{margin:4px 0 0;overflow-wrap:anywhere;max-height:3em;overflow:auto}
    small,.labels{font-size:12px;color:var(--qc-muted)}
    button{cursor:pointer;border:1px solid var(--qc-line);padding:10px 14px;border-radius:10px;font-weight:650;flex-shrink:0}
    .angles{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:18px 0}
    figure{margin:0;min-width:0}
    figcaption{font-weight:650;margin-bottom:6px}
    .film{background:#121215;border-radius:10px;display:grid;place-items:center;aspect-ratio:16/9;position:relative;overflow:hidden}
    video{width:100%;height:100%;object-fit:contain;position:absolute;inset:0}
    .film span{color:#ddd;text-align:center;padding:8px;font-size:13px}
    .rail{position:relative;font-variant-numeric:tabular-nums}
    .labels{margin-bottom:10px}.labels button{padding:7px 10px}
    .rail:after{content:"";position:absolute;left:50%;bottom:14px;height:26px;width:2px;background:#d3974b;pointer-events:none}
    .strip{height:5px;border-radius:4px;background:var(--qc-line);margin-top:4px;position:relative;overflow:hidden}
    i{display:block;position:absolute;height:100%;background:#359772}i.failed{background:#b94d42}
    input{width:100%;margin:1px 0 12px;padding:0;cursor:pointer}
    footer{justify-content:flex-start;flex-wrap:wrap;font-variant-numeric:tabular-nums}
    footer small{margin-left:auto}
    @media(max-width:700px){dialog{padding:14px}.angles{grid-template-columns:1fr;gap:10px;margin:12px 0}.film{max-height:26dvh;width:100%}footer small{margin-left:0}footer{gap:7px 12px}}
    dialog.trim{width:min(1000px,96vw);overscroll-behavior:contain}
    .trim .angles{grid-template-columns:repeat(2,minmax(0,1fr));margin:14px 0}
    .trim .film{width:100%;max-height:34dvh}
    @media(max-width:580px){.trim .angles{gap:6px}.trim figcaption{display:block;font-size:14px}.trim figcaption small{display:block;font-size:10px}.trim .film span{font-size:11px}}
  `]
})
export class MomentPlayerComponent implements OnDestroy {
  private http=inject(HttpClient);
  private dialog=viewChild.required<ElementRef<HTMLDialogElement>>("dialog");
  private screens=viewChildren<ElementRef<HTMLVideoElement>>("screen");
  private loading=new Subscription();
  private timer?:ReturnType<typeof setInterval>;
  private previous=0;
  sessionId=input.required<string>();
  footage=input.required<Footage>();
  videoWindow=input<[number,number]>();
  clips=input<Clip[]>([]);
  original=signal<Clip|undefined>(undefined);
  picked=output<Clip[]>();
  views=views;
  event=signal<Moment|null>(null);
  pieces=signal<Record<View,Piece[]>>({door:[],table:[]});
  pos=signal(0);
  playing=signal(false);
  clock=clock;
  offset=(s:number)=>offset(Math.round(s));
  private injector=inject(Injector);

  open(e:Moment,original?:Clip){
    this.reset();
    this.event.set(e);
    this.original.set(original);
    const [begin,end]=this.videoWindow()??[-Infinity,Infinity];
    const parts:Record<View,Piece[]>={door:[],table:[]};
    for(const view of views)for(const [a,b] of this.footage()[view]){
      const from=Math.max(-radius,Math.max(a,begin)-e.videoSecond),to=Math.min(radius,Math.min(b,end)-e.videoSecond);
      if(to>from)parts[view].push({from,to});
    }
    this.pieces.set(parts);
    const first=Math.min(...views.flatMap(v=>parts[v].map(p=>p.from)));
    if(!Number.isFinite(first)){this.reset();return;}
    this.pos.set(original?original.from-e.videoSecond:first);
    this.dialog().nativeElement.showModal();
    // Load only the two currently visible spans. A gap must not shift one angle relative to the other.
    afterNextRender(()=>this.sync(),{injector:this.injector});
  }
  summary(view:View){
    const list=this.pieces()[view];
    if(!list.length)return "Нет записи";
    const seconds=list.reduce((sum,p)=>sum+p.to-p.from,0);
    return list.length===1 ? offset(list[0].from)+" … "+offset(list[0].to) : seconds+" с · есть разрывы";
  }
  active(view:View){
    return this.pieces()[view].find(p=>p.from<=this.pos() && p.to>this.pos());
  }
  private fetchPiece(view:View,piece:Piece){
    const at=this.event()!.videoSecond;
    const url="/api/krampus/sessions/"+this.sessionId()+"/moments/"+view;
    piece.url="";
    this.loading.add(this.http.get(url,{params:{from:at+piece.from,to:at+piece.to},responseType:"blob",timeout:30000}).subscribe({
      next:file=>{piece.url=URL.createObjectURL(file);this.changed();},
      error:()=>{piece.failed=true;this.changed();}
    }));
  }
  private changed(){
    this.pieces.update(p=>({...p}));
    this.sync();
  }
  loaded(view:View,screen:HTMLVideoElement){
    const part=this.active(view);
    if(this.videoWindow() && part && part.url===screen.currentSrc && !part.ready){
      part.ready=true;this.changed();
    }
  }
  mediaError(view:View,screen:HTMLVideoElement){
    const part=this.active(view);
    if(part?.url && part.url===screen.currentSrc && !part.failed){part.failed=true;this.changed();}
  }
  sync(){
    if(!this.event())return;
    this.screens().forEach(({nativeElement:video},i)=>{
      const view=views[i],part=this.active(view);
      if(!part || part.failed){video.pause();return;}
      if(part.url===undefined)this.fetchPiece(view,part);
      if(!part.url){video.pause();return;}
      if(video.src!==part.url)video.src=part.url;
      if(video.readyState<1)return;
      const delta=this.pos()-part.from;
      if(Math.abs(video.currentTime-delta)>(this.playing() ? .24 : .04))video.currentTime=delta;
      if(!this.playing())video.pause();
      else if(video.paused && video.readyState>=2)void video.play().catch(err=>{
        if(err.name!=="AbortError" && this.active(view)===part)this.pause();
      });
    });
  }
  seek(value:number){this.pos.set(Math.min(39.99,value));this.sync();}
  toggle(from?:number,to?:number){
    if(this.playing()){this.pause();return;}
    const clips=views.flatMap(v=>this.pieces()[v]);
    const end=to??Math.max(...clips.map(p=>p.to));
    const start=from??Math.min(...clips.map(p=>p.from));
    if(this.pos()<start || this.pos()>=end-.1)this.seek(start);
    this.playing.set(true);this.sync();
    this.previous=performance.now();
    this.timer=setInterval(()=>{
      const now=performance.now(),seconds=(now-this.previous)/1000;
      this.previous=now;
      const waiting=this.screens().some(({nativeElement:v},i)=>{
        const p=this.active(views[i]);return p&&!p.failed&&(!p.url||v.readyState<2);
      });
      if(waiting){
        this.screens().forEach(s=>s.nativeElement.pause());
        return;
      }
      const next=this.pos()+seconds;
      if(next>=end){this.pause();this.seek(end-.05);}
      else this.seek(next);
    },100);
  }
  pause(){clearInterval(this.timer);this.playing.set(false);this.screens().forEach(s=>s.nativeElement.pause());}
  reset(){
    this.pause();this.loading.unsubscribe();this.loading=new Subscription();
    for(const view of views)for(const p of this.pieces()[view])if(p.url)URL.revokeObjectURL(p.url);
    this.screens().forEach(({nativeElement:v})=>{v.removeAttribute("src");v.load();});
    this.pieces.set({door:[],table:[]});this.event.set(null);
  }
  ngOnDestroy(){this.reset();}
}
