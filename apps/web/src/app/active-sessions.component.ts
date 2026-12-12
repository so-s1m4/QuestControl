import {VrOperator,VrCover,teamColor} from "./vr-operator";
import { Component, ElementRef, HostListener, OnDestroy, computed, inject, signal, viewChild } from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { HttpClient } from "@angular/common/http";
import { RouterLink } from "@angular/router";
import { Subscription, finalize, timeout } from "rxjs";
import { locationLabel } from "./core/location-label";

interface Game {
  gameId?:string;
  id:string; kind:"krampus"|"vr"|"room"; name:string; locationId:string; location:string;
  roomId?:string; room?:string; members?:string[]; paused?:boolean;
  remaining:number|null; total:number|null; elapsed:number|null;
  artifacts?:boolean[]; count?:number; action?:string; age?:number;
}

const actions:Record<string,string>={
  activatedMask:"Сработала маска", pulledRope:"Потянули за канат",
  triggeredTooth:"Вставили зуб", reachedTileThreshold:"Сработали пятнашки"
};

@Component({
  selector:"app-active-sessions",standalone:true,imports:[RouterLink,NgTemplateOutlet,VrCover],
  templateUrl:"./active-sessions.component.html",styleUrl:"./active-sessions.component.css"
})
export class ActiveSessionsComponent implements OnDestroy {
  // Same order as table0 … table4 on the Krampus controller.
  readonly artifacts=["Кристалл","Книга","Кубок","Нож","Анкх"];
  private host=inject(ElementRef<HTMLElement>);
  private http=inject(HttpClient);
  private data=signal<Game[]>([]);
  private snapshot=0;
  private now=signal(Date.now());
  private poll=setInterval(()=>this.load(),3000);
  private tick=setInterval(()=>{if(this.data().length&&!document.hidden)this.now.set(Date.now());},1000);
  private request?:Subscription;
  private leave?:ReturnType<typeof setTimeout>;
  private observer=new ResizeObserver(()=>this.measure());
  private list=viewChild.required<ElementRef<HTMLDialogElement>>("list");
  capacity=signal(0);
  ops=inject(VrOperator);
  teamColor=teamColor;
  hover=this.ops.hover;
  top=signal(0);
  games=computed(()=>this.data().map(g=>{
    const delta=Math.max(0,Math.floor((this.now()-this.snapshot)/1000));
    const passed=g.paused?0:delta;
    const left=g.remaining===null?null:Math.max(0,g.remaining-passed);
    const seconds=left??(g.elapsed===null?null:g.elapsed+passed);
    const minutes=Math.floor(((g.age??0)+delta)/60);
    const action=actions[g.action??""];
    const location=locationLabel(g.location);
    return {...g,key:g.kind+"-"+g.id,site:location==="Escapers St. Pölten"?"Санкт-Пёльтен":location,
      link:g.kind==="vr"?"/vr-sankt-poelten":g.kind==="krampus"?"/krampus":"/rooms",
      params:{locationId:g.locationId,session:g.kind==="vr"?g.id:null,roomId:g.kind==="room"?g.roomId:null},
      cover:g.kind==="krampus"?"kr":g.kind==="room"?"room":/ocean|sea|deep|вод|depth/i.test(g.name)?"sea":"portal",
      color:g.paused||left===null?"#a5a5a5":left>900?"#62da9d":left>300?"#ffb761":"#ff7770",
      percent:left!==null&&g.total?Math.min(100,100*left/g.total):null,
      time:seconds===null?"":String(Math.floor(seconds/60)).padStart(2,"0")+":"+String(seconds%60).padStart(2,"0"),
      event:action?action+" · "+(minutes?minutes+" мин назад":"только что"):"",
      detail:g.kind==="vr"?g.members?.join(" · "):g.kind==="room"?g.room:""
    };
  }));
  visible=computed(()=>this.games().slice(0,Math.max(0,this.capacity()-(this.games().length>this.capacity()?1:0))));
  selected=computed(()=>this.visible().find(g=>g.key===this.hover()));

  ngAfterViewInit(){
    this.observer.observe(this.host.nativeElement.parentElement!);
    this.load();
  }
  @HostListener("window:resize")
  measure(){
    const first=this.host.nativeElement.nextElementSibling;
    if(!first)return;
    const bottom=document.querySelector(".shell-location")?.getBoundingClientRect().bottom??0;
    this.capacity.set(innerWidth<=760?0:Math.max(0,Math.floor((first.getBoundingClientRect().top-bottom-36)/58)));
    this.hover.set("");
  }
  @HostListener("document:visibilitychange")
  load(){
    if(document.hidden||this.request)return;
    this.request=this.http.get<Game[]>("/api/active-sessions").pipe(timeout(7000),finalize(()=>this.request=undefined))
      .subscribe({next:games=>{
        this.snapshot=Date.now();
        this.now.set(this.snapshot);
        this.data.set(games);this.ops.observe(games);
        if(!games.length)this.list().nativeElement.close();
      },error:()=>{this.data.set([]);this.list().nativeElement.close();}});
  }
  show(key:string,el:HTMLElement){
    this.keep();
    const rect=el.getBoundingClientRect();
    this.top.set(Math.max(8,Math.min(innerHeight-365,rect.top+rect.height/2-16)));
    this.hover.set(key);
  }
  keep(){clearTimeout(this.leave);}
  hide(){this.keep();this.leave=setTimeout(()=>this.hover.set(""),180);}
  @HostListener("document:keydown.escape")
  close(){this.keep();this.hover.set("");this.list().nativeElement.close();}
  ngOnDestroy(){
    this.hover.set("");clearInterval(this.tick);clearInterval(this.poll);this.keep();
    this.request?.unsubscribe();this.observer.disconnect();
  }
}
