import {Component,computed,inject,signal} from "@angular/core";
import {DatePipe,JsonPipe} from "@angular/common";
import {HttpClient} from "@angular/common/http";
import {FormsModule} from "@angular/forms";
import {RouterLink} from "@angular/router";
import {CameraStream,LiveCamera,cameraEndpoint} from "../../core/camera-stream";
import {finalize} from "rxjs";

type Key={id:string;name:string;scopes:string[];location_ids:string[];created_at:string;expires_at:string|null;last_used_at:string|null;revoked_at:string|null};
type Settings={keys:Key[];locations:{id:string;name:string}[];scopes:{id:string;label:string;group:string}[]};
type EventRow={entity_id:string;action:string;request_id:string;created_at:string;after_state?:{route?:string;status?:number;action?:string;station?:string}};
type Operation={summary:string;description:string;"x-scope":string|null;parameters:{name:string;in:string;required:boolean;schema:{format?:string;type:string;minimum?:number;maximum?:number;default?:number}}[];
  requestBody?:{content:{"application/json":{example:object;schema:object}}};responses:Record<string,{description:string;content:{"application/json":{schema:object}}}>};
type Spec={info:{description:string};paths:Record<string,Record<string,Operation>>};
type LanService={id:string;name:string;target:string};

type View="Камеры"|"Локальная сеть"|"Ключи"|"Создание"|"Документация"|"Журнал";

@Component({
  selector:"app-external-api",standalone:true,imports:[RouterLink,FormsModule,DatePipe,JsonPipe],
  templateUrl:"./external-api.component.html",styleUrl:"./external-api.component.css"
})
export class ExternalApiComponent {
  private http=inject(HttpClient);
  private settings="/api/settings/external-api";
  readonly base=location.origin+"/api/external/v1";
  readonly tabs:View[]=["Ключи","Камеры","Локальная сеть","Документация","Журнал"];
  readonly data=signal<Settings|null>(null);
  readonly lan=signal<LanService[]>([]);
  serviceName="";
  serviceTarget="";
  readonly docs=signal<Spec|null>(null);
  readonly history=signal<EventRow[]>([]);
  readonly view=signal<View>("Ключи");
  readonly busy=signal(false);
  readonly notice=signal("");
  readonly secret=signal("");
  readonly search=signal("");
  readonly groups=computed(()=>[...new Set(this.data()?.scopes.map(s=>s.group))]);
  readonly operations=computed(()=>{
    const needle=this.search().trim().toLowerCase();
    return Object.entries(this.docs()?.paths||{}).flatMap(([path,methods])=>Object.entries(methods).map(([method,op])=>({
      path,method:method.toUpperCase(),op,body:op.requestBody?.content["application/json"],
      output:(op.responses[200]||op.responses[202]).content["application/json"].schema
    }))).filter(({path,method,op})=>[path,method,op.summary,op["x-scope"],op.description].join(" ").toLowerCase().includes(needle));
  });
  name="";
  days=30;
  permanent=false;
  grants=new Set<string>();
  locations=new Set<string>();
  now=Date.now();
  readonly cameras=signal<LiveCamera[]>([]);
  readonly loadingCameras=signal(false);
  readonly selected=signal<LiveCamera|null>(null);
  readonly status=signal("");
  private player=new CameraStream(this.http);
  private loadId=0;
  refreshCameras(){
    const loadId=++this.loadId;
    this.notice.set("");this.loadingCameras.set(true);
    this.http.get<{items:LiveCamera[]}>(cameraEndpoint).subscribe({
      next:data=>{if(loadId===this.loadId){this.cameras.set(data.items);this.loadingCameras.set(false);}},
      error:()=>{if(loadId===this.loadId){this.cameras.set([]);this.loadingCameras.set(false);this.notice.set("Не удалось получить список камер Home Assistant.");}}
    });
  }
  videoKey(){
    const locationIds=this.cameras().map(c=>c.locationId);
    this.switchTo("Создание");
    this.name="Видеопотоки WebRTC";
    this.grants.add("cameras:live");
    locationIds.forEach(id=>this.locations.add(id));
  }
  stop(){
    this.player.stop();
    this.selected.set(null);this.status.set("");
  }
  ngOnDestroy(){this.stop();}
  preview(camera:LiveCamera,video:HTMLVideoElement){
    this.notice.set("");
    this.selected.set(camera);
    this.status.set("Получаем видео и звук…");
    video.muted=false;
    void this.player.start(camera,video,
      message=>{this.stop();this.notice.set(message);},
      ()=>this.status.set("Нажмите ▶ на видео для воспроизведения со звуком."));
  }
  constructor(){
    this.http.get<Settings>(this.settings).subscribe({
      next:data=>this.data.set(data),
      error:e=>{if(e.status!==403)this.notice.set("Не удалось загрузить настройки внешнего API.");}
    });
  }
  onToggle(event:Event){this.now=Date.now();if(!(event.target as HTMLDetailsElement).open){this.stop();this.secret.set("");this.notice.set("");}}
  active(key:Key){return !key.revoked_at&&(key.expires_at===null||Date.parse(key.expires_at)>this.now);}
  count(){return this.data()?.keys.filter(key=>this.active(key)).length;}
  keyName(id:string){return this.data()?.keys.find(k=>k.id===id)?.name||id;}
  placeNames(key:Key){return this.data()?.locations.filter(l=>key.location_ids.includes(l.id)).map(l=>l.name).join(", ");}
  toggle(values:Set<string>,id:string){if(values.has(id))values.delete(id);else values.add(id);}
  dangerous(){return this.data()?.scopes.some(s=>s.group!=="Чтение"&&this.grants.has(s.id));}
  switchTo(view:View){
    if(this.busy())return;
    if(this.secret()&&!confirm("Ключ сохранён? После закрытия его нельзя показать повторно."))return;
    this.stop();this.secret.set("");this.view.set(view);this.notice.set("");this.now=Date.now();
    if(view==="Создание"){
      this.name="";this.days=30;this.permanent=false;this.grants.clear();this.locations.clear();
    }
    if(view==="Документация"&&!this.docs()){
      this.http.get<Spec>(this.settings+"/openapi.json").subscribe({
        next:spec=>this.docs.set(spec),error:()=>this.notice.set("Не удалось загрузить документацию.")
      });
    }
    if(view==="Камеры")this.refreshCameras();
    if(view==="Локальная сеть")this.http.get<LanService[]>(this.settings+"/lan").subscribe({
      next:rows=>this.lan.set(rows),error:()=>this.notice.set("Не удалось загрузить список сервисов.")
    });
    if(view==="Журнал")this.http.get<EventRow[]>(this.settings+"/activity").subscribe({
      next:events=>this.history.set(events),error:()=>this.notice.set("Не удалось загрузить журнал.")
    });
  }
  addService(){
    if(this.busy()||!confirm("Открыть этот ресурс всем ключам с правом lan:read на этой площадке?"))return;
    this.busy.set(true);this.notice.set("");
    this.http.post<LanService>(this.settings+"/lan",{name:this.serviceName.trim(),target:this.serviceTarget.trim()})
      .pipe(finalize(()=>this.busy.set(false))).subscribe({
        next:row=>{this.lan.update(rows=>[row,...rows]);this.serviceName="";this.serviceTarget="";},
        error:e=>this.notice.set(e.status===409?"Проверьте комнату и дубликаты адреса.":"Проверьте адрес. Разрешены только пути без параметров и адреса сети Raspberry Pi.")
      });
  }
  removeService(row:LanService){
    if(this.busy()||!confirm("Закрыть доступ через API к «"+row.name+"» для всех ключей?"))return;
    this.busy.set(true);this.notice.set("");
    this.http.delete(this.settings+"/lan/"+row.id).pipe(finalize(()=>this.busy.set(false))).subscribe({
      next:()=>this.lan.update(rows=>rows.filter(s=>s.id!==row.id)),
      error:()=>this.notice.set("Не удалось удалить ресурс.")
    });
  }
  create(){
    if(this.busy()||(this.dangerous()&&!confirm("Вы выбрали чувствительные данные или управление. Выдать эти права системе «"+this.name.trim()+"»?")))return;
    this.busy.set(true);this.notice.set("");
    this.http.post<{key:Key;token:string}>(this.settings,{
      name:this.name.trim(),days:this.permanent?"never":this.days,scopes:[...this.grants],locationIds:[...this.locations]
    }).pipe(finalize(()=>this.busy.set(false))).subscribe({
      next:({key,token})=>{
        this.data.update(d=>d&&({...d,keys:[key,...d.keys]}));
        this.view.set("Ключи");this.secret.set(token);
      },
      error:()=>this.notice.set("Не удалось выпустить ключ. Проверьте параметры и обновите список перед повтором.")
    });
  }
  revoke(key:Key){
    if(this.busy()||!confirm("Отозвать ключ «"+key.name+"»? Система потеряет доступ."))return;
    this.busy.set(true);this.notice.set("");
    this.http.delete(this.settings+"/"+key.id).pipe(finalize(()=>this.busy.set(false))).subscribe({
      next:()=>{
        key.revoked_at=new Date().toISOString();
        this.data.update(d=>d&&({...d,keys:[...d.keys]}));
        this.notice.set("Ключ отозван.");
      },error:()=>this.notice.set("Не удалось отозвать ключ. Обновите список и проверьте его состояние.")
    });
  }
  async copy(){
    try{await navigator.clipboard.writeText(this.secret());this.notice.set("Ключ скопирован.");}
    catch{this.notice.set("Скопируйте ключ вручную.");}
  }
  download(){
    const a=document.createElement("a");
    a.href=URL.createObjectURL(new Blob([JSON.stringify(this.docs(),null,2)],{type:"application/json"}));
    a.download="questcontrol-openapi.json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
  codes(op:Operation){return Object.entries(op.responses).map(([code,r])=>({code,description:r.description}));}
  example(path:string,body?:object,params:Operation["parameters"]=[]){
    const query=params.filter(p=>p.in==="query"&&p.required).map(p=>{
      const value=p.name==="date"?"2026-01-01":p.name==="from"?"2026-01-01T00:00:00Z":p.name==="to"?"2026-02-01T00:00:00Z":"<"+p.name+">";
      return p.name+"="+value;
    }).join("&");
    if(query)path+="?"+query;
    const command=body?' -H "Content-Type: application/json" -H "Idempotency-Key: $(uuidgen)" -d \''+JSON.stringify(body)+'\'':"";
    return 'curl -sS -H "Authorization: Bearer $QC_KEY"'+command+' "'+this.base+path+'"';
  }
}
