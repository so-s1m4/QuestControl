import {Component,Input,OnInit,OnDestroy,ChangeDetectorRef,inject} from "@angular/core";
import {JsonPipe} from "@angular/common";
import {FormsModule} from "@angular/forms";
import {HttpClient} from "@angular/common/http";
import {firstValueFrom} from "rxjs";
import {io,Socket} from "socket.io-client";
import QRCode from "qrcode";

type Insight={stage:string;origin?:string;done:string;problem:string;source:string;specificity:number;minutesAtStep:number;remaining:number};
type SensorHint={reason:string;when:[string,string|number][];levels:Record<string,string[]>};
type Observation={clues:string[];hintLevel?:number;contextOnly?:boolean;next?:Record<string,string>;follow?:Record<string,string>;ask?:Record<string,string>;replies?:string[]};
type GuideStep={done:Record<string,string>;ask:Record<string,string>;hint:Record<string,string>};
type Card={tileHints?:Record<string,string>[];spoilers?:string;guideEnd?:Record<string,string>;guide?:GuideStep[];observations?:Observation[];scene?:string;placementHint?:Record<string,string>;sensorHints?:SensorHint[];id:string;name:string;signs:string;facts:string;difficulty:string;keywords:string[];levels:Record<string,string[]>;recordings?:Record<string,(string|null)[]>;sensor?:{key:string;value:string|number|boolean}};
type Book={conversation_enabled?:boolean;writer:string;microphone:string;output_device:string;enabled:boolean;language:string;voice:string;ttl:number;cards:Card[];revision:number;game_id:string};
type LunaTrace={interpretation?:{result?:{confirmed:string;meaning:string;nextAction:string}};metrics?:{input:number;output:number;cached:number;ms:number;calls:number};writing?:{status:string;input:unknown;proposed?:string};session:string;question:string;dialogue:{role:string;text:string}[];status?:"sent"|"cached"|"failed";model?:string;instructions?:string;input?:unknown;result?:unknown};
type Question={corrected?:string;evidence?:string;phase?:string;key:string;text:string;kind:string;ms:number};
type State={replay?:{id:string;answer:string;status:string};actions?:{action:string;observed_at:string}[];automatic:boolean;epoch:number;puzzle:string|null;question:Question|null};
type Draft={id:string;answer:string;level:number;expires:string;status:string;accepted_at?:string;started_at?:string;finished_at?:string};
const actionNames:Record<string,string>={pulledRope:"Натяжение верёвки",activatedMask:"Срабатывание маски",triggeredTooth:"Геркон у зуба медведя",reachedTileThreshold:"Порог пятнашек"};
const labels:Record<string,string>={draft:"Готова к подтверждению",queued:"Передаём агенту",accepted:"Агент принял команду",started:"Начато воспроизведение",finished:"Воспроизведение завершено",error:"Ошибка доставки или проигрывателя",unknown:"Нет подтверждения от проигрывателя",expired:"Команда устарела",rejected:"Отклонено"};

@Component({selector:"app-krampus-radio",standalone:true,imports:[FormsModule,JsonPipe],template:`
@if(book && (book.enabled||admin)){
<div class="radio"><header><h3>Связь с командой</h3>@if(admin){<button (click)="toggleSettings()" [attr.aria-expanded]="settings">Настройки</button>}</header>
@if(settings){<fieldset><legend>База игры</legend><label><input type="checkbox" [(ngModel)]="book.enabled"> Включить для локации</label>
<label>Язык <select [(ngModel)]="book.language"><option value="de">Deutsch</option><option value="ru">Русский</option></select></label>
<label><input type="checkbox" [(ngModel)]="book.conversation_enabled"> Использовать историю всей игры в подсказках оператора</label>
<label>Срок отправки, секунд <input type="number" min="15" max="600" [(ngModel)]="book.ttl"></label>
<label>Источник записи <select [(ngModel)]="book.microphone"><option value="phone">Телефон игроков</option><option value="operator">Устройство оператора</option></select></label>
<label>Модель формулировки <select [(ngModel)]="book.writer"><option value="luna">GPT-6 Luna · контекст игры</option><option value="qwen">Qwen 2.5 · локально</option><option value="book">Точные фразы базы</option></select></label>
<label>Голос <select [(ngModel)]="book.voice"><option value="sturm">Крампус из вступления · Ash</option><option value="winter">Зимний Крампус</option><option value="frost">Морозный Крампус</option></select></label>
<small>Один голос для рации и демо. @if(book.voice==='sturm'){Для озвучки текст подсказки отправляется в OpenAI.}</small>
<audio controls preload="none" aria-label="Пример выбранного голоса" [src]="'/api/krampus-radio/demo/voice/'+book.language+'?voice='+book.voice"></audio>
<label>Выход Pi (пусто — устройство room-agent)<input [(ngModel)]="book.output_device"></label>
<p>Распознавание Vosk small · язык модели соответствует языку игры. Формулировки берутся из трёх уровней карточки.</p>
<label>Карточки игры <select [ngModel]="newCard?.id||''" (ngModelChange)="selectCard($event)">
<option value="">Выберите загадку</option>@for(c of catalog;track c.id){<option [value]="c.id">{{c.name}}</option>}</select></label>
<button (click)="addCard()">Добавить загадку</button>
@if(newCard){<label>Название <input [(ngModel)]="newCard.name"></label>
<label>Признаки этапа <input [(ngModel)]="newCard.signs"></label><label>Допустимые факты <input [(ngModel)]="newCard.facts"></label>
<label>Типичные затруднения <input [(ngModel)]="newCard.difficulty"></label>
<label>Что видит команда и как меняется загадка <textarea rows="5" maxlength="2500" [(ngModel)]="newCard.scene"></textarea></label>
@if(newCard.placementHint;as placement){@for(lang of ['de','ru','en'];track lang){<label>Когда место на столе свободно · {{lang}} <input [(ngModel)]="placement[lang]"></label>}}
<label>Что пока остаётся секретом <textarea maxlength="1200" [(ngModel)]="newCard.spoilers"></textarea></label>
@if(newCard.tileHints;as hints){<details><summary>Что уже известно о пятнашках</summary>
@for(step of hints;track $index;let n=$index){<fieldset><legend>{{["Только нашли поле","Потянули за верёвку","Нашли крест","Активировали маску","Услышали слова","Нашли страницу"][n]}}</legend>@for(lang of ["de","ru","en"];track lang){<label>{{lang}} <textarea [(ngModel)]="step[lang]"></textarea></label>}</fieldset>}</details>}
<label>Слова вопроса через запятую <input [(ngModel)]="keywordText"></label>
<details><summary>Шаги подсказки</summary>
@for(step of newCard.guide;track $index;let n=$index){<fieldset><legend>Шаг {{n+1}}</legend>
@for(lang of ['de','ru','en'];track lang){<details><summary>{{lang}}</summary>
<label>Как команда сообщает о выполнении <input [(ngModel)]="step.done[lang]"></label>
<label>Что предложить сделать <textarea [(ngModel)]="step.hint[lang]"></textarea></label>
<label>Как уточнить, выполнен ли шаг <input [(ngModel)]="step.ask[lang]"></label></details>}
<button (click)="removeGuideStep(n)">Удалить шаг</button></fieldset>}
@if(newCard.guideEnd;as end){@for(lang of ['de','ru','en'];track lang){<label>После последнего шага · {{lang}} <input [(ngModel)]="end[lang]"></label>}}
<button (click)="addGuideStep()">Добавить шаг</button></details>
<button (click)="addObservation()">Добавить описание игроков</button>
@for(row of newCard.observations;track $index){
<label>Как игроки описывают увиденное <textarea rows="2" [ngModel]="row.clues.join(' | ')" (change)="setClues(row,$event)"></textarea></label>
<label><input type="checkbox" [(ngModel)]="row.contextOnly"> Только если команда уже обсуждает эту загадку</label>
@if(row.ask){<label>Короткие ответы, подтверждающие эту тему <input [ngModel]="row.replies?.join(' | ')||''" (change)="row.replies=splitClues($event)"></label>}
@if(!row.next){<label>С какого намёка начать <select [ngModel]="row.hintLevel??0" (ngModelChange)="row.hintLevel=$event">
<option [ngValue]="0">Лёгкий намёк</option><option [ngValue]="1">Направление действия</option><option [ngValue]="2">Конкретный шаг</option></select></label>}
@if(row.next;as next){@for(lang of ['de','ru','en'];track lang){<label>Ответ на наблюдение · {{lang}} <input [(ngModel)]="next[lang]"></label>}}
@if(row.follow;as follow){@for(lang of ['de','ru','en'];track lang){<label>При повторном вопросе · {{lang}} <input [(ngModel)]="follow[lang]"></label>}}
@if(row.ask;as ask){@for(lang of ['de','ru','en'];track lang){<label>Уточнение без контекста · {{lang}} <input [(ngModel)]="ask[lang]"></label>}}}
<label>Ключ датчика для автоматического выбора <input [(ngModel)]="sensorKey" placeholder="Например, mask"></label>
@if(sensorKey){<label>Ожидаемое значение <input [(ngModel)]="sensorValue" placeholder="Например, 1"></label>}
@for(lang of ['de','ru','en'];track lang){<fieldset><legend>{{lang}}</legend>@for(level of [0,1,2];track level){
<label>{{['Намёк','Направление','Следующий шаг'][level]}} <input [(ngModel)]="newCard.levels[lang][level]"></label>
<label>Запись <select [ngModel]="newCard.recordings?.[lang]?.[level]||''" (ngModelChange)="setRecording(lang,level,$event)">
<option value="">Синтезировать по тексту</option>@for(h of hints;track h.id){<option [value]="h.id">{{h.name}}</option>}</select></label>}</fieldset>}
@for(rule of newCard.sensorHints;track $index){<details><summary>{{rule.reason}}</summary>
@for(lang of ['de','ru','en'];track lang){<fieldset><legend>{{lang}}</legend>@for(level of [0,1,2];track level){
<label>{{['Намёк','Направление','Следующий шаг'][level]}} <input [(ngModel)]="rule.levels[lang][level]"></label>}</fieldset>}</details>}
<button (click)="appendCard()">Внести в базу</button>}</fieldset><fieldset>

<button [disabled]="busy" (click)="save()">Сохранить</button></fieldset>}
@if(!book.enabled){<small>Рация выключена</small>}
@if(book.enabled){<small aria-live="polite">{{radioStatus}}</small><small>{{session?(book.microphone==='phone'?'Источник — телефон игроков':'Источник — микрофон устройства оператора'):'Для записи запустите игровую сессию'}}</small>
@if(state?.replay;as last){
<div class="radio-tools"><small>{{repeatRequest===last.id?'Игроки просят повторить':'Последняя запись в комнате'}}</small><p>{{last.answer}}</p>
<button [disabled]="busy||last.status!=='finished'" [class.send]="repeatRequest===last.id" (click)="repeat(last.id)">{{last.status==='finished'?(repeatRequest===last.id?'Подтвердить повтор':'Повторить в комнате'):'Воспроизводится…'}}</button></div>}
@if(!questionKey && session){<p>{{phase==='recording'?'Команда задаёт вопрос…':phase==='processing'?'Распознаём вопрос…':'Ожидаем вопрос команды'}}</p>}
@if(questionKey){<label>Вопрос команды<textarea [ngModel]="question" (ngModelChange)="correct($event)" (blur)="saveCorrection()" rows="2"></textarea></label>
@if(alert){<p role="alert" class="alert">{{alert}} {{state?.question?.evidence}}</p>}
@if(state?.question?.text && state.question.text!==question){<small>Исходная расшифровка · {{state.question.text}}</small>}
<label>Тема <select [disabled]="busy" [ngModel]="topicOverride" (ngModelChange)="overrideTopic($event)">
<option value="">Определить по разговору</option>@for(card of book.cards;track card.id){<option [value]="card.id">{{card.name}}</option>}</select></label>
@if(topicName){<p>Загадка — {{topicName}}</p>}
@if(insight;as info){
<details class="radio-tools" open><summary>Подсказка {{info.specificity}} из 5 · {{info.source}}</summary>
<p>{{info.done}}</p><p>{{info.problem}}</p>
<small>{{info.stage}} · {{info.origin==='luna'?'Ответ Luna':info.origin==='operator'?'Правка оператора':'Резервная подсказка'}}</small>
<small>На этом шаге {{minutes(info.minutesAtStep*60)}} мин · Осталось {{minutes(info.remaining)}} мин</small></details>}
@if(sensorReason){<p>{{sensorReason}}</p>}
@if(clarifying){<p>Тема неясна. Крампус может уточнить, над чем работает команда.</p>}
<button [disabled]="busy||!question.trim()" (click)="prepare()">{{answer?"Обновить подсказку":"Подготовить подсказку"}}</button>
@if(answer){<label>Что услышат игроки<textarea [readonly]="!editing" [ngModel]="answer" (ngModelChange)="answer=$event" rows="3"></textarea></label>
@if(audio){<audio [src]="audio" controls preload="auto"></audio><small>Предпрослушивание на устройстве оператора</small>}
@if(!audio && !editing && draft?.status==='draft'){<button [disabled]="busy" (click)="retryAudio()">Загрузить запись ещё раз</button>}
<div class="actions">
<button class="send" [disabled]="busy||editing||!audio||draft?.status!=='draft'" (click)="send()">Отправить в комнату</button>
<button [disabled]="busy||clarifying||draft?.status!=='draft'||(insight ? insight.specificity===1 : draft.level===0)" (click)="adjust(-1)">Мягче</button>
<button [disabled]="busy||clarifying||draft?.status!=='draft'||(insight ? insight.specificity===5 : draft.level===2)" (click)="adjust(+1)">Конкретнее</button>
<button [disabled]="busy||(!editing && draft?.status!=='draft')" (click)="edit()">{{editing?'Озвучить версию':'Редактировать'}}</button>
<button [disabled]="busy||(!editing && draft?.status!=='draft')" (click)="reject()">Отклонить</button></div>}
@if(draft){<p aria-live="polite">{{statusLabel()}}</p>@if(draft.accepted_at){<small>Агент принял · {{time(draft.accepted_at)}}</small>}@if(draft.started_at){<small>Начало · {{time(draft.started_at)}}</small>}@if(draft.finished_at){<small>Конец · {{time(draft.finished_at)}}</small>}}}
@if(trace;as t){<details class="radio-tools"><summary>Что получила Luna</summary>
<small>Сессия · {{t.session}}</small><p>{{t.status==='sent'?'Запрос отправлен в '+t.model:t.status==='cached'?'Использован ответ Luna на тот же запрос':t.status==='failed'?'Запрос к Luna не удался':t.writing?'Шаг подсказки выбран локально.':'QuestControl обработал вопрос локально. Запрос к Luna не отправлялся.'}}</p>
<strong>Вопрос</strong><p>{{t.question}}</p>
<strong>История этой сессии</strong>
@for(turn of t.dialogue;track $index){<p>{{turn.role==='player'?'Команда':'Крампус'}} · {{turn.text}}</p>}@empty{<p>История пуста.</p>}
@if(t.interpretation?.result;as interpretation){<strong>Как Luna поняла вопрос</strong>
<p>{{interpretation.meaning}}</p><p>{{interpretation.confirmed}}</p><p>{{interpretation.nextAction}}</p>
<details><summary>Запрос на разбор диалога</summary><pre>{{t.interpretation | json}}</pre></details>}
@if(t.metrics;as m){@if(m.calls){
<p>Запросов к Luna · {{m.calls}} · {{(m.ms/1000).toFixed(1)}} с</p>
<p>Токены на входе · {{m.input}} · из кеша · {{m.cached}} · на выходе · {{m.output}}</p>}}
@if(t.input){<details><summary>Полный контекст и инструкции</summary><pre>{{t.instructions}}</pre><pre>{{t.input | json}}</pre></details>}
@if(t.result){<small>Выбор модели</small><pre>{{t.result | json}}</pre>}
@if(t.writing;as w){<p>{{w.status==='accepted'?'Ответ сформулировала Luna':'Использована фраза из базы'}}</p><details><summary>Формулировка и проверка ответа</summary><pre>{{w | json}}</pre></details>}
</details>}
<details class="radio-tools"><summary>Подключение рации</summary><button class="primary" [disabled]="busy||!session" (click)="connectRadio()">{{receiver?'Показать QR рации':'Подключить рацию'}}</button>
@if(qr){<div class="pair">@if(book.microphone==='phone'){<img [src]="qr" alt="QR для телефона">}<div><a [href]="link" target="_blank" rel="noopener">Открыть рацию</a><p>{{phase==='recording'?'Идёт запись вопроса…':phase==='processing'?'Запись закончена. Распознаём…':'Отсканируйте один раз за игру. Удерживайте кнопку на телефоне, чтобы говорить.'}}</p></div></div>}
</details>
<details class="radio-tools"><summary>Загадка и история срабатываний</summary><label>Выбор загадки вручную <select [disabled]="busy||!session" [ngModel]="state?.puzzle||''" (ngModelChange)="stage($event)">
<option value="">Этап неизвестен</option>@for(c of book.cards;track c.id){<option [value]="c.id">{{c.name}}</option>}</select></label>
<p>{{card()? (state?.automatic?'Совпал признак датчика. ':'Этап подтвердил оператор. ')+card()?.signs : 'Команда может начать с любой загадки.'}}</p>
@if(state?.actions?.length){<details><summary>Что уже сработало в этой игре</summary>
@for(event of state.actions;track event.action){<small>{{time(event.observed_at)}} · {{actionNames[event.action]}}</small>}</details>}
</details>
}</div>}
@if(error){<p role="alert" class="alert">{{error}}</p>}`,
styleUrl:"./radio.component.css"})
export class RadioComponent implements OnInit,OnDestroy{
  @Input({required:true}) room="";@Input() session="";
  private http=inject(HttpClient);private cd=inject(ChangeDetectorRef);
  private timer?:ReturnType<typeof setTimeout>;private closed=false;private pollSession="";private generation=0;
  book:Book|null=null;state:State|null=null;draft:Draft|null=null;admin=false;settings=false;busy=false;editing=false;
  newCard:Card|null=null;catalog:Card[]=[];hints:{id:string;name:string}[]=[];sensorKey="";sensorValue="";keywordText="";phase="";
  trace:LunaTrace|null=null;
  clarifying=false;topicName="";sensorReason="";private tableReading?:string|null;
  receiver?:Socket;radioStatus="";private receiverSession="";private speaker?:AudioContext;private nextAudio=0;
  readonly actionNames=actionNames;
  repeatRequest="";
  insight?:Insight;
  minutes(seconds:number){return Math.ceil(seconds/60);}
  topicOverride="";questionKey="";question="";answer="";error="";alert="";link="";qr="";audio="";
  get base(){return "/api/rooms/"+this.room+"/krampus-radio";}
  private post<T>(path:string,body:unknown){return firstValueFrom(this.http.post<T>(this.base+path,body));}
  hasCard(id:string){return this.book?.cards.some(card=>card.id===id);}
  observation(key:string,session?:string){
    if(!session || this.pollSession!==session)return "";
    const names:Record<string,string>={rope:"pulledRope",mask:"activatedMask",bearItem:"triggeredTooth",puzzle15:"reachedTileThreshold"};
    const event=this.state?.actions?.find(item=>item.action===names[key]);
    return event ? this.actionNames[event.action]+" в этой игре · "+this.time(event.observed_at) : "";
  }
  card(){return this.book?.cards.find(c=>c.id===this.state?.puzzle);}
  time(value:string){return new Date(value).toLocaleTimeString();}
  statusLabel(){return labels[this.draft?.status||""]||"";}
  async ngOnInit(){
    try{this.admin=["OWNER","ADMIN"].includes(JSON.parse(atob((sessionStorage.getItem("access_token")||"").split(".")[1])).role);}catch{}
    await this.run(async()=>{this.book=await firstValueFrom(this.http.get<Book|null>(this.base+"/book"));this.catalog=structuredClone(this.book?.cards||[]);});
    void this.poll();
  }
  private async run(fn:()=>Promise<void>){if(this.busy)return;this.busy=true;this.error="";try{await fn();}catch(e:any){this.error=e.error?.error||e.message||"Нет соединения";}finally{this.busy=false;this.cd.markForCheck();}}
  private clear(){this.repeatRequest="";this.insight=undefined;this.trace=null;this.generation++;this.clarifying=false;this.topicName="";this.sensorReason="";this.tableReading=undefined;if(this.audio)URL.revokeObjectURL(this.audio);this.audio="";this.answer="";this.editing=false;this.draft=null;}
  private async discard(){const old=this.draft;this.clear();if(old?.status==="draft")await this.post("/"+old.id+"/reject",{});}
  private async poll(){
    if(this.closed)return;
    const sid=this.session;
    if(this.pollSession!==sid){if(this.receiverSession!==sid)this.closeRadio();if(this.pollSession&&this.draft)this.error="Игра закончилась или сменилась. Предыдущая карточка закрыта.";this.pollSession=sid;this.clear();this.state=null;this.qr=this.questionKey=this.alert="";}
    if(sid&&this.book?.enabled&&!this.busy){
      try{
        const s=await firstValueFrom(this.http.get<State>(this.base+"/session/"+sid));
        if(this.closed||sid!==this.session||this.busy)return;
        if(this.state&&this.state.epoch!==s.epoch){this.clear();this.error="Этап изменился. Предыдущая карточка закрыта."; }
        this.state=s;this.phase=s.question?.phase||"";
        if(s.question?.key&&s.question.key!==this.questionKey){
          this.clear();this.qr="";this.topicOverride="";this.questionKey=s.question.key;this.question=s.question.corrected??s.question.text;
          this.alert=({assistance:"Команда просит о помощи. Проверьте запрос перед отправкой.",help:"Вызов помощи или просьба остановить игру. Свяжитесь с командой.",fault:"Возможна неисправность. Свяжитесь с командой и проверьте механизм.",unclear:"Вопрос неразборчив. Уточните у команды."} as Record<string,string>)[s.question.kind]||"";
          this.cd.markForCheck();
          if(s.question.kind==="question"||s.question.kind==="assistance")await this.prepare();
        }
        const draft=this.draft;
        if(draft&&!["rejected","expired","finished","error"].includes(draft.status)){
          const result=await firstValueFrom(this.http.get<{status:string}>(this.base+"/"+draft.id+"/status"));
          if(this.draft===draft)Object.assign(draft,result);
        }
      }catch{if(this.draft?.status==="draft")this.draft.status="expired";this.error="Нет актуального состояния сессии. Проверьте соединение.";}
      finally{this.cd.markForCheck();this.schedule();}return;
    }this.schedule();
  }
  private schedule(){if(!this.closed)this.timer=setTimeout(()=>void this.poll(),this.qr?600:2200);}
  async toggleSettings(){
    this.settings=!this.settings;
    if(!this.settings||!this.book)return;
    this.catalog=structuredClone(this.book.cards);
    this.newCard=null;
    await this.run(async()=>{this.hints=await firstValueFrom(this.http.get<{id:string;name:string}[]>("/api/rooms/"+this.room+"/voice-hints"));});
  }
  selectCard(key:string){
    this.newCard=structuredClone(this.catalog.find(c=>c.id===key)||null);
    if(this.newCard){
      this.newCard.levels.en??=["","",""];
      for(const rule of this.newCard.sensorHints??[])rule.levels.en??=["","",""];
    }
    this.keywordText=this.newCard?.keywords.join(", ")||"";
    this.sensorKey=this.newCard?.sensor?.key||"";this.sensorValue=String(this.newCard?.sensor?.value??"");
  }
  addGuideStep(){if(this.newCard)(this.newCard.guide??=[]).push({done:{},ask:{},hint:{}});}
  removeGuideStep(index:number){this.newCard?.guide?.splice(index,1);if(this.newCard?.guide?.length===0)delete this.newCard.guide;}
  addObservation(){if(this.newCard)(this.newCard.observations??=[]).push({clues:[]});}
  splitClues(event:Event){return (event.target as HTMLInputElement).value.split("|").map(s=>s.trim()).filter(Boolean);}
  setClues(row:{clues:string[]},event:Event){row.clues=this.splitClues(event);}
  addCard(){this.keywordText=this.sensorKey=this.sensorValue="";this.newCard={id:crypto.randomUUID(),name:"",signs:"",facts:"",difficulty:"",keywords:[],levels:{ru:["","",""],de:["","",""],en:["","",""]}};}
  setRecording(lang:string,level:number,value:string){
    if(!this.newCard)return;
    this.newCard.recordings??={de:[null,null,null],ru:[null,null,null]};(this.newCard.recordings[lang]??=[null,null,null])[level]=value||null;
  }
  appendCard(){
    const c=this.newCard;if(!c)return;
    for(const group of [c.levels,...(c.sensorHints??[]).map(rule=>rule.levels)]){
      if(group.en?.every(line=>!line.trim()))delete group.en;
    }
    if(c.observations)c.observations=c.observations.filter(row=>row.clues.length);
    c.keywords=this.keywordText.split(",").map(k=>k.trim()).filter(Boolean);
    if(this.sensorKey.trim()){
      let value:string|boolean|number=this.sensorValue.trim();
      if(value==="true"||value==="false")value=value==="true";
      else if(value!==""&&Number.isFinite(Number(value)))value=Number(value);
      c.sensor={key:this.sensorKey.trim(),value};
    }else delete c.sensor;
    const idx=this.catalog.findIndex(row=>row.id===c.id);
    if(idx===-1)this.catalog.push(c);else this.catalog[idx]=c;
    this.newCard=null;
  }
  save(){return this.run(async()=>{if(!this.book)return;this.appendCard();await firstValueFrom(this.http.put(this.base+"/book",{...this.book,cards:this.catalog}));this.book=await firstValueFrom(this.http.get<Book>(this.base+"/book"));this.settings=false;this.clear();});}
  stage(puzzle:string){return this.run(async()=>{await this.discard();await this.post("/stage",{session:this.session,puzzle:puzzle||null});this.state=await firstValueFrom(this.http.get<State>(this.base+"/session/"+this.session));this.qr="";});}
  connectRadio(){return this.run(async()=>{
    const sid=this.session;
    if(!this.speaker)this.speaker=new AudioContext();
    await this.speaker.resume();
    const a=await this.post<{channel:string;language:string}>("/pair",{session:sid});
    if(this.closed||sid!==this.session)return;
    this.link=location.origin+"/krampus-radio#"+new URLSearchParams({channel:a.channel,lang:a.language});
    this.qr=await QRCode.toDataURL(this.link);
    if(this.receiver){if(!this.receiver.active)this.receiver.connect();return;}
    this.receiverSession=sid;
    const socket=this.receiver=io("/krampus-intercom",{transports:["websocket"],auth:cb=>cb({session:sid,room:this.room,token:sessionStorage.getItem("access_token")})});
    socket.on("presence",state=>{this.radioStatus=state.players?"Телефон на связи":"Ожидаем телефон игроков";this.cd.markForCheck();});
    socket.on("air",active=>{this.radioStatus=active?"Игроки говорят…":"Телефон на связи";this.cd.markForCheck();});
    socket.on("disconnect",()=>{this.radioStatus="Связь с рацией прервана";this.cd.markForCheck();});
    socket.on("connect_error",()=>{this.radioStatus="Не удалось подключить рацию";this.cd.markForCheck();});
    socket.on("pcm",(data:ArrayBuffer)=>{
      const ctx=this.speaker;if(!ctx||ctx.state!=="running"||sid!==this.session)return;
      const pcm=new Int16Array(data),buffer=ctx.createBuffer(1,pcm.length,16000);
      const samples=buffer.getChannelData(0);for(let i=0;i<pcm.length;i++)samples[i]=pcm[i]/32768;
      if(this.nextAudio>ctx.currentTime+0.5)return;
      const play=ctx.createBufferSource();play.buffer=buffer;play.connect(ctx.destination);
      const at=Math.max(ctx.currentTime+0.025,this.nextAudio);play.start(at);this.nextAudio=at+buffer.duration;
    });
  });}
  private closeRadio(){this.receiverSession="";this.receiver?.disconnect();this.receiver=undefined;void this.speaker?.close().catch(()=>{});this.speaker=undefined;this.nextAudio=0;this.radioStatus="";}
  overrideTopic(topic:string){this.topicOverride=topic;return this.prepare();}
  saveCorrection(){
    if(!this.question.trim()||this.question===(this.state?.question?.corrected??this.state?.question?.text))return;
    void this.post("/correction",{session:this.session,key:this.questionKey,text:this.question}).catch(()=>{this.error="Не удалось сохранить исправление вопроса.";this.cd.markForCheck();});
  }
  correct(value:string){this.question=value;const old=this.draft;this.clear();this.alert="";if(old?.status==="draft")void this.post("/"+old.id+"/reject",{}).catch(()=>{});}
  adjust(delta:number){
    if(this.insight)return this.prepare(undefined,undefined,this.insight.specificity+delta);
    return this.prepare((this.draft?.level??0)+delta);
  }
  prepare(level?:number,answer?:string,specificity?:number){return this.run(async()=>{
    const previousReading=this.tableReading;
    const previousInfo=this.insight;
    const fixedTopic=specificity!==undefined||answer!==undefined?previousInfo?.stage.split("/")[0]:undefined;
    await this.discard();const version=this.generation;const sid=this.session;
    const input={session:sid,epoch:this.state?.epoch,puzzle:this.state?.puzzle,question:this.question,specificity,topicOverride:this.topicOverride||fixedTopic,questionKey:this.state?.question?.key,level,answer,tableReading:answer!==undefined?previousReading:undefined};
    const proposed=await this.post<{replayId?:string;insight?:Insight;debug:LunaTrace;answer:string;level:number;clarifying:boolean;topicId:string|null;reason?:string;tableReading?:string|null}>("/proposal",input);
    if(this.closed||this.generation!==version||this.session!==sid)return;
    this.insight=proposed.insight??(answer!==undefined&&previousInfo?{...previousInfo,origin:"operator"}:undefined);
    this.trace=proposed.debug;this.sensorReason=proposed.reason||"";this.tableReading=proposed.tableReading;this.clarifying=proposed.clarifying;this.topicName=input.questionKey?(this.book?.cards.find(c=>c.id===proposed.topicId)?.name||""):"";
    if(proposed.replayId){
      this.repeatRequest=proposed.replayId;
      this.clarifying=false;
      return;
    }
    this.answer=proposed.answer;this.cd.markForCheck();
    const d=await this.post<Draft>("/draft",{...input,coach:this.insight,tableReading:proposed.tableReading,level:proposed.level,answer:proposed.answer});
    if(this.closed||this.generation!==version||this.session!==sid)return;
    this.answer=d.answer;this.draft=d;await this.loadAudio(d,sid);
  });}
  retryAudio(){return this.run(async()=>{if(this.draft?.status==="draft")await this.loadAudio(this.draft,this.session);});}
  private async loadAudio(d:Draft,sid:string){
    const blob=await firstValueFrom(this.http.get(this.base+"/"+d.id+"/audio",{responseType:"blob"}));
    if(this.closed||this.draft!==d||this.session!==sid)return;
    this.audio=URL.createObjectURL(blob);
  }
  edit(){if(this.editing)return this.prepare(this.draft?.level,this.answer);
    return this.run(async()=>{if(this.draft)await this.post("/"+this.draft.id+"/reject",{});this.editing=true;if(this.audio)URL.revokeObjectURL(this.audio);this.audio="";});}
  reject(){return this.run(async()=>{await this.discard();this.questionKey="";this.qr="";this.alert="";this.questionKey=this.state?.question?.key||"";this.alert="Подсказка отклонена";});}
  repeat(id:string){return this.run(async()=>{
    const session=this.session;
    const result=await this.post<{ok:boolean} >("/"+id+"/repeat",{session});
    if(session!==this.session)return;
    if(!result.ok)throw Error("Агент не принял повтор. Попробуйте ещё раз.");
    if(this.repeatRequest===id){this.repeatRequest="";this.sensorReason="Повтор отправлен.";}
    if(this.state?.replay?.id===id)this.state.replay.status="queued";
  });}
  send(){return this.run(async()=>{const d=this.draft;if(d?.status!=="draft"||this.editing||d.answer!==this.answer)return;d.status="queued";await this.post("/"+d.id+"/send",{});});}
  ngOnDestroy(){this.closeRadio();this.closed=true;clearTimeout(this.timer);this.clear();}
}
