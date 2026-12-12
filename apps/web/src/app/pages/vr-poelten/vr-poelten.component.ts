import {VrOperator,VrCover,teamColor} from "../../vr-operator";
import {VrDesktopComponent} from "./vr-desktop.component";
import { ElementRef, input, output, ViewChild, Component, OnDestroy, computed, inject, signal, HostListener } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import { Subscription, finalize, timeout } from "rxjs";

type VisitTask={date:string;booking:string;clubId:string;name:string;time:string;inMinutes:number;players:number;session?:string;count:number;sync?:string};
type Shift={next:VisitTask|null;tasks:VisitTask[];failed:boolean};
type Stats={samples:number;games:{game_name:string;minutes:number|null;plays:number;paid:number;trial:number}[];stations:{name:string;usage:number|null;drain:number|null;errors:number}[]};
type VrStatus={location:{id:string;name:string};device:{online:boolean;latencyMs:number|null};ready:boolean};
type Station={name:string;online:boolean|null;error:string|null;battery:number|null;session:string|null;frame?:string|null};
type Match={controls?:{canRemove?:boolean;leader:string;deltas:number[];joinable:string[];removable:string[];pause:boolean;resume:boolean};id:string;gameId:string;manageable:boolean;game:string;members:string[];duration:number|null;remaining:number|null};
type Action="leave"|"adjust"|"pause"|"resume"|"create"|"join"|"changepaidtime"|"terminate";
type Mode="trial"|"paid"|"included";
type Launch={prices:Partial<Record<Mode,string>>;languages:Record<string,number>;min:number;max:number;
  times:number[];stations:string[];revision:string};
type Board={desktop:boolean;options?:{native?:boolean;mode:boolean;languages:Action[];codes?:Partial<Record<Action,string[]>>};stations:Station[];catalog:{id:string;name:string;launch?:Launch}[];active:Match[];commands:Action[]};
const base="/api/vr/sankt-poelten";
const problems=(s:Station)=>s.online===false || !!s.error || (s.battery!==null && s.battery<=20);
@Component({
  selector:"app-vr-poelten", standalone:true, imports:[RouterLink,VrDesktopComponent,VrCover],
  templateUrl:"./vr-poelten.component.html",styleUrl:"./vr-poelten.component.css"
})
export class VrPoeltenComponent implements OnDestroy {
  visit=input<{ref:Record<string,string>;title:string;suggestion:string}|null>(null);
  ops=inject(VrOperator);
  teamColor=teamColor;
  repeat=input(false);
  party=input(0);
  adjustChoices=computed(()=>this.currentMatch()?.controls?.deltas??[]);
  chosenRisk=computed(()=>this.stations().some(s=>this.chosen().includes(s.name)&&!this.ready(s)));
  desired=signal(2);
  swapFrom=signal("");
  replacement=signal<{session:string;from:string;to:string}|null>(null);
  chooseReplacement(dialog:HTMLDialogElement,m:Match,from:string){
    this.openAction(dialog,"join",m);
    this.swapFrom.set(from);
  }
  finishReplacement(dialog:HTMLDialogElement,m:Match){
    const swap=this.replacement();
    if(!swap||swap.session!==m.id||!m.members.includes(swap.to)||!m.controls?.removable.includes(swap.from))return;
    this.openAction(dialog,"leave",m);
    this.chosen.set([swap.from]);this.confirming.set(true);
  }
  stale=computed(()=>!!this.error()&&!!this.board());
  shift=signal<Shift|null>(null);
  stats=signal<Stats|null>(null);
  shiftOpen=signal(false);
  busyTask=signal("");
  reportError=signal("");
  ready=(s:Station)=>!s.session&&s.online===true&&!s.error&&s.battery!==null&&s.battery>20;
  recommendations=computed(()=>this.available().filter(this.ready).sort((a,b)=>b.battery!-a.battery!));
  recommend(){
    this.chosen.set(this.recommendations().slice(0,this.desired()).map(s=>s.name));
    this.overrides.set({});
  }
  loadShift(){
    if(this.visit()||document.hidden)return;
    this.requests.add(this.http.get<Shift>(base+"/shift").pipe(timeout(15000)).subscribe({
      next:v=>this.shift.set(v?.tasks?v:null),error:()=>this.shift.set(null)}));
  }
  showStats(dialog:HTMLDialogElement){
    this.menu.set(false);dialog.showModal();this.stats.set(null);this.reportError.set("");
    this.requests.add(this.http.get<Stats>(base+"/stats").subscribe({next:v=>this.stats.set(v),error:()=>this.reportError.set("Нет данных")}));
  }
  append(task:VisitTask){
    if(!task.session||this.busyTask()||!confirm("Добавить строки без новой оплаты?"))return;
    this.busyTask.set(task.session);
    this.requests.add(this.http.post(base+"/append/"+task.session,{}).pipe(finalize(()=>{this.busyTask.set("");this.loadShift()}))
      .subscribe({next:()=>this.message.set("Игры добавлены без повторной оплаты."),error:()=>this.message.set("Проверьте синхронизацию в разделе «Сессии».")}));
  }
  bookingParams(t:VisitTask){return {vrDate:t.date,vrBooking:t.booking,vrClub:t.clubId,locationId:this.status()?.location?.id};}
  stepStation(by:number){
    const stations=this.stations();
    if(stations.length)this.zoom.set(stations[(stations.findIndex(s=>s.name===this.zoom())+by+stations.length)%stations.length].name);
  }
  @HostListener("window:keydown",["$event"])
  arrows(event:KeyboardEvent){
    if(!this.zoom()||!["ArrowLeft","ArrowRight"].includes(event.key))return;
    event.preventDefault();this.stepStation(event.key==="ArrowLeft"?-1:1);
  }
  private presetKey(){
    const ref=this.visit()?.ref;
    return "vr.repeat:"+[ref?.source,ref?.clubId,ref?.date,ref?.id].join(":");
  }
  private lastShift=0;
  private pending?:{until:number;check:(board:Board)=>boolean};
  private checkResult(b:Board){
    if(!this.pending)return;
    if(this.pending.check(b)){this.message.set(this.action()==="adjust"?"ARVI принял команду. Таймер QuestControl обновлён.":"Изменения видны в ARVI.");this.pending=undefined;}
    else if(Date.now()>this.pending.until){this.message.set("Изменение не подтверждено. Проверьте ARVI перед повтором.");this.pending=undefined;}
  }
  visitClosed=output<string>();
  @ViewChild("catalog") catalog!:ElementRef<HTMLDialogElement>;
  ngAfterViewInit(){
    if(this.visit())this.catalog.nativeElement.showModal();
  }
  private router=inject(Router);
  private route=inject(ActivatedRoute);
  selected=signal("");
  closeSession(){
    void this.router.navigate([], {relativeTo:this.route,queryParams:{session:null},queryParamsHandling:"merge",replaceUrl:true});
  }
  urgent(s:Station){
    const game=this.board()?.active.find(g=>g.members.includes(s.name));
    return (game?.remaining??Infinity)<=900;
  }
  stationStatus(s:Station){
    return s.online===false?"Нет связи":s.error||(s.battery===0?"Разряжена":s.session|| (s.online===true?"Свободна":"Статус неизвестен"));
  }
  @HostListener("document:click",["$event"])
  @HostListener("document:keydown.escape",["$event"])
  closeMenu(event:Event){
    if(event.type==="keydown" || !(event.target instanceof Element && event.target.closest(".vr-more")))this.menu.set(false);
  }
  menu=signal(false);
  readonly problems=problems;
  private http=inject(HttpClient);
  private requests=new Subscription();
  private timer=setInterval(()=>this.load(),1000);
  private lastCheck=0;
  private checking=false;
  status=signal<VrStatus|null>(null);
  board=signal<Board|null>(null);
  loading=signal(false);
  launching=signal(false);
  error=signal("");
  launchError=signal("");
  updated=signal("");
  previews=signal(sessionStorage.getItem("vr.previews")!=="off");
  filter=signal("Все");
  search=signal("");
  zoom=signal("");
  stations=computed(()=>this.board()?.stations??[]);
  focused=computed(()=>this.stations().find(s=>s.name===this.zoom()));
  startable=computed(()=>this.board()?.catalog.filter(g=>!this.board()?.options?.native||g.launch)??[]);
  launchInfo=computed(()=>this.action()==="create"&&this.board()?.options?.native?
    this.startable().find(g=>g.id===this.game())?.launch:null);
  games=computed(()=>{
    const clean=(v:string)=>v.trim().toLowerCase().replace(/^er: */,"");
    const suggested=clean(this.visit()?.suggestion||"");
    return this.startable().filter(g=>g.name.toLowerCase().includes(this.search().trim().toLowerCase()))
      .sort((a,b)=>Number(clean(b.name)===suggested)-Number(clean(a.name)===suggested));
  });
  readonly filters=[
    {name:"Все",test:(s:Station)=>true},
    {name:"В игре",test:(s:Station)=>!!s.session},
    {name:"Свободны",test:(s:Station)=>!s.session && !s.error && s.online===true},
    {name:"Готовы",test:this.ready},
    {name:"Внимание",test:problems}
  ];
  visible=computed(()=>this.stations().filter(this.filters.find(f=>f.name===this.filter())!.test));
  count=(test:(s:Station)=>boolean)=>this.stations().filter(test).length;
  delta=signal(0);
  matchFor(name:string){return this.board()?.active.find(item=>item.members.includes(name));}
  showControl(action:Action,item:Match){
    const c=item.controls;
    if(!item.manageable||action==="create")return false;
    switch(action){
      case "adjust":return !!c?.deltas.length;
      case "leave":return !!c?.removable.length;
      case "join":return !!c?.joinable.length;
      case "pause":case "resume":return !!c?.[action];
      case "terminate":return !!c;
      default:return true;
    }
  }
  readonly labels={leave:"Убрать игрока",adjust:"Изменить время",pause:"Пауза",resume:"Продолжить",create:"Новая игра",join:"Добавить игрока",changepaidtime:"Изменить время",terminate:"Завершить игру"};
  action=signal<Action>("create");
  target=signal<Match|null>(null);
  game=signal("");
  private readonly names:Record<string,string>={
    de:"Deutsch",en:"English",ru:"Русский",es:"Español",fr:"Français",it:"Italiano",
    "zh-Hans":"简体中文",ja:"日本語","zh-Hant":"繁體中文",ar:"العربية",hi:"हिन्दी",id:"Bahasa Indonesia",
    pt:"Português",tr:"Türkçe",cs:"Čeština",bg:"Български",uk:"Українська",pl:"Polski",
    lv:"Latviešu",sk:"Slovenčina",nl:"Nederlands",hu:"Magyar",he:"עברית"
  };
  languages=computed(()=>(this.launchInfo()?Object.keys(this.launchInfo()!.languages):this.board()?.options?.codes?.[this.action()]??["de","en","ru"])
    .map(code=>({code,name:this.names[code]??code})));
  language=signal("de");
  mode=signal<Mode|null>(null);
  individual=signal(false);
  overrides=signal<Record<string,string>>({});
  stationLanguage(name:string){return this.overrides()[name]??this.language();}
  setLanguage(name:string,value:string){
    this.overrides.update(current=>({...current,[name]:value}));
  }
  setDefault(value:string){
    this.language.set(value);
    this.overrides.set({});
  }
  assignments=computed(()=>Object.fromEntries(this.chosen().map(n=>[n,this.stationLanguage(n)])));

  minutes=signal(60);
  chosen=signal<string[]>([]);
  confirming=signal(false);
  sending=signal(false);
  message=signal("");
  gameTitle=computed(()=>this.target()?.game||this.board()?.catalog.find(g=>g.id===this.game())?.name);
  currentMatch=computed(()=>this.board()?.active.find(m=>m.id===this.target()?.id));
  available=computed(()=>this.stations().filter(s=>{
    const c=this.currentMatch()?.controls;
    if(this.action()==="leave")return c?.removable.includes(s.name);
    if(this.action()==="join")return s.battery!==0&&c?.joinable.includes(s.name);
    return s.battery!==0&&this.filters[2].test(s)&&(!this.launchInfo()||this.launchInfo()!.stations.includes(s.name));
  }));
  private revision="";
  chooseGame(id:string){
    this.game.set(id);
    const info=this.launchInfo();
    this.revision=info?.revision??"";
    this.chosen.set([]);
    this.mode.set(info?(this.visit()&&info.prices.paid?"paid":info.prices.trial?"trial":info.prices.included?"included":"paid"):
      this.action()==="create"&&this.board()?.options?.mode?"trial":null);
    this.setDefault(this.languages().find(l=>l.code==="de")?.code??this.languages()[0]?.code??"");
    this.minutes.set(info&&!info.times.includes(60)?info.times[0]:60);
    this.desired.set(Math.max(info?.min??1,Math.min(info?.max??8,this.party()||2)));
    if(this.visit()&&this.repeat()&&this.action()==="create"){
      const saved=sessionStorage.getItem(this.presetKey());
      if(saved){
        const prior=JSON.parse(saved);
        const names=this.available().filter(s=>prior.stations.includes(s.name)).map(s=>s.name);
        this.chosen.set(names);
        if(this.languages().some(l=>l.code===prior.language))this.setDefault(prior.language);
        for(const n of names)if(this.languages().some(l=>l.code===prior.languages?.[n]))this.setLanguage(n,prior.languages[n]);
        this.message.set("Перенесены доступные станции и поддерживаемые языки. Проверьте состав.");
      }else this.message.set("На этом устройстве нет прошлых настроек. Выберите станции.");
    }
  }
  modeTitle=computed(()=>this.mode()==="paid"?"Платно":this.mode()==="included"?"Включено":"Trial");
  price=computed(()=>this.launchInfo()?.prices[this.mode()??"trial"]);

  valid=computed(()=>{
    const a=this.action(), b=this.board(), t=this.target();
    if(this.stale()||!b?.commands.includes(a)||!this.gameTitle()||this.sending())return false;
    if(a==="create"&&b.options?.native){
      const info=this.launchInfo();
      if(!info||this.revision!==info.revision||!this.price()||!info.times.includes(this.minutes())||
        this.chosen().length<info.min||this.chosen().length>info.max)return false;
    }
    if(a==="create" && !!b.options?.mode!==!!this.mode())return false;
    if(this.individual()!==!!b.options?.languages.includes(a))return false;
    if((a==="create"||this.individual()) && [this.language(),...Object.values(this.assignments())].some(code=>!this.languages().some(l=>l.code===code)))return false;
    if(a!=="create" && (!t || !b.active.some(m=>m.id===t.id && m.gameId===t.gameId && m.manageable && m.members.join()===t.members.join())))return false;
    if(a!=="create"){
      const now=this.currentMatch();
      if(!now||!this.showControl(a,now)||now.controls?.leader!==t?.controls?.leader)return false;
      if(a==="adjust")return !!now.controls?.deltas.includes(this.delta());
      if(a==="pause"||a==="resume")return true;
      if(a==="join"||a==="leave")return this.chosen().length===1&&this.available().some(s=>s.name===this.chosen()[0]);
    }
    if(a==="create" && (!this.chosen().length || !this.chosen().every(n=>this.available().some(s=>s.name===n))))return false;
    return a==="terminate"||(Number.isInteger(this.minutes()) && this.minutes()>0 && this.minutes()<=180);
  });
  openAction(dialog:HTMLDialogElement,a:Action,item:Match|null=null,game=""){
    this.swapFrom.set("");this.delta.set(0);this.target.set(item);this.action.set(a);this.message.set("");this.chooseGame(item?.gameId||game);
    this.individual.set(!!this.board()?.options?.languages.includes(a));
    this.confirming.set(false);
    dialog.showModal();
  }
  choose(n:string){
    if(this.action()==="leave"||this.action()==="join"){this.chosen.set([n]);return;}
    if(this.chosen().includes(n)){
      this.overrides.update(current=>{const next={...current};delete next[n];return next;});
    }
    this.chosen.update(list=>list.includes(n)?list.filter(x=>x!==n):[...list,n]);
  }
  submit(dialog:HTMLDialogElement){
    if(!this.valid())return;
    if(!this.confirming()){this.confirming.set(true);return;}
    const action=this.action(),target=this.target();
    const cmd={booking:this.visit()?.ref,nonce:crypto.randomUUID(),confirmed:true,action,game:this.game(),session:target?.id,
      revision:this.revision||undefined,mode:this.mode()??undefined,languages:this.individual()?this.assignments():undefined,
      delta:action==="adjust"?this.delta():undefined,members:target?.members,stations:this.chosen(),language:action==="create"?this.language():undefined,
      minutes:action==="create"||action==="changepaidtime"?this.minutes():undefined};
    const swap=this.swapFrom();
    const previous=this.board()?.active.map(m=>m.id)??[];
    const before=this.currentMatch();
    this.sending.set(true);
    this.requests.add(this.http.post(base+"/command",cmd).pipe(timeout(25000),finalize(()=>{this.sending.set(false);dialog.close();if(!this.visit())this.load();}))
      .subscribe({next:()=>{
          if(action==="create"&&this.visit()){
            sessionStorage.setItem(this.presetKey(),JSON.stringify({stations:cmd.stations,languages:cmd.languages,language:cmd.language}));
            this.message.set("ARVI принял запуск. Проверьте статус в истории.");
            return;
          }
          this.message.set("ARVI принял команду. Проверяем состояние…");
          this.pending={until:Date.now()+20000,check:b=>{
            if(action==="create")return b.active.some(g=>!previous.includes(g.id)&&g.gameId===cmd.game&&cmd.stations.every(n=>g.members.includes(n)));
            const m=b.active.find(g=>g.id===cmd.session);
            if(action==="terminate")return !m;
            if(!m)return false;
            if(action==="join"||action==="leave"){
              const changed=m.members.includes(cmd.stations[0])===(action==="join");
              if(changed&&swap&&action==="join")this.replacement.set({session:m.id,from:swap,to:cmd.stations[0]});
              if(changed&&action==="leave")this.replacement.set(null);
              return changed;
            }
            if(action==="adjust"&&m.remaining!=null&&before?.remaining!=null)
              return cmd.delta!>0?m.remaining>before.remaining:m.remaining<before.remaining-25||m.remaining===0;
            if(action==="changepaidtime")return m.remaining!=null&&m.duration!=null&&m.remaining+m.duration===cmd.minutes!*60;
            return action==="pause"?!!m.controls?.resume:!!m.controls?.pause;
          }};
        },
        error:e=>this.message.set(e.error?.error==="BOOKING_CHANGED"?"Бронь изменилась. Обновите список броней.":e.status===422?"ARVI отклонил команду. Проверьте доступность игры и лицензию.":e.status===409?"Команда остановлена. Обновите данные и проверьте сессию.":e.status===400||e.status===403?"Команда недоступна.":"Результат неизвестен. Проверьте ARVI перед повтором.")}));
  }
  ngOnInit(){
    this.requests.add(this.route.queryParamMap.subscribe(params=>{this.selected.set(params.get("session")||"");this.shiftOpen.set(params.has("shift"));if(params.has("shift"))this.lastShift=0;}));
    this.load(true);
  }
  ngOnDestroy(){clearInterval(this.timer);this.requests.unsubscribe();}
  @HostListener("document:visibilitychange")
  visibility(){if(!document.hidden)this.load(true);else this.board.set(null);}
  load(force=false){
    if(document.hidden)return;
    if(!this.visit() && !this.checking && (force || Date.now()-this.lastCheck>=30000)){
      this.checking=true;
      this.lastCheck=Date.now();
      this.requests.add(this.http.get<VrStatus>(base+"/status").pipe(timeout(6000),finalize(()=>this.checking=false))
        .subscribe({next:v=>this.status.set(v),error:()=>this.status.set(null)}));
    }
    if(!this.visit()&&Date.now()-this.lastShift>60000){this.lastShift=Date.now();this.loadShift();}
    if(this.loading())return;
    this.loading.set(true);
    const frames=!this.visit() && this.previews();
    this.requests.add(this.http.get<Board>(base+"/board",{params:{previews:frames?"1":"0"}})
      .pipe(timeout(13000),finalize(()=>this.loading.set(false))).subscribe({
        next:value=>{
          if(document.hidden)return;
          if(!this.previews())value.stations.forEach(s=>delete s.frame);
          this.board.set(value);this.checkResult(value);
          this.updated.set(new Date().toLocaleTimeString("ru-RU"));
          this.error.set("");
        },error:e=>{
          if([401,403,409].includes(e.status))this.board.set(null);
          this.error.set(e.status===403?"Нет доступа к этой локации.":e.error?.error==="LOGIN"?
            "Откройте ARVI и войдите в панель. Станции появятся здесь автоматически.":e.error?.error==="FORMAT"?
            "Формат данных ARVI изменился. Проверьте станции в штатной панели.":"Нет свежих данных. Повторяем подключение…");
        }
      }));
  }
  toggle(){
    this.previews.update(v=>!v);
    sessionStorage.setItem("vr.previews",this.previews()?"on":"off");
    if(!this.previews()){
      this.zoom.set("");
      this.board.update(b=>b && {...b,stations:b.stations.map(({frame,...s})=>s)});
    }
    this.load();
  }
  clock(seconds:number|null){
    if(seconds===null)return "—";
    return Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
  }
  launch(){
    if(this.launching())return;
    const panel=window.open("about:blank","_blank");
    if(panel)panel.opener=null;
    this.launching.set(true);this.launchError.set("");
    this.requests.add(this.http.post<{url:string}>(base+"/launch",{}).pipe(timeout(10000),finalize(()=>this.launching.set(false)))
      .subscribe({next:r=>{if(panel)panel.location.href=r.url;else window.location.href=r.url;},
        error:()=>{panel?.close();this.launchError.set("Не удалось открыть ARVI.");}}));
  }
}
