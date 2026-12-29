import { Component, inject, signal } from "@angular/core";
import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { FormsModule } from "@angular/forms";
import { firstValueFrom } from "rxjs";

type Status = { scheduled:boolean; failed:boolean; busy:boolean; go2rtc:boolean; files:{name:string;size:number}[] };

@Component({
  selector:"app-backups", standalone:true, imports:[FormsModule],
  templateUrl:"./backups.component.html", styleUrl:"./backups.component.css"
})
export class BackupsComponent {
  private http=inject(HttpClient);
  status=signal<Status|null>(null);
  busy=signal(false);
  message=signal("");
  error=signal("");
  password="";
  archivePassword="";
  repeat="";
  selected="";

  constructor() {
    this.http.get<Status>("/api/backups").subscribe({
      next:data=>this.status.set(data),
      error:()=>this.error.set("Не удалось получить список копий. Обновите страницу.")
    });
  }

  choose(name:string) {
    this.selected=name;
    this.password=this.archivePassword=this.repeat="";
    this.error.set("");
    this.message.set("");
  }

  async download() {
    if(this.busy()) return;
    this.error.set("");
    this.message.set("");
    if(!this.selected){
      if(this.archivePassword.trim().length<16) return this.error.set("Для архива нужно не менее 16 символов.");
      if(this.archivePassword===this.password) return this.error.set("Придумайте отдельный пароль для архива.");
      if(this.repeat!==this.archivePassword) return this.error.set("Пароли архива не совпадают.");
    }
    this.busy.set(true);
    try {
      const body=this.selected?{password:this.password,name:this.selected}
        :{password:this.password,archivePassword:this.archivePassword};
      const response=await firstValueFrom(this.http.post("/api/backups/download",body,{responseType:"blob",observe:"response"}));
      if(!response.body || response.body.size<48) throw new Error();
      const url=URL.createObjectURL(response.body);
      const a=document.createElement("a");
      a.href=url;
      a.download=response.headers.get("content-disposition")?.match(/filename="([\w.-]+\.qcb)"/)?.[1] || "QuestControl.qcb";
      a.click();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
      this.message.set("Скачивание началось. Сохраните пароль отдельно от файла.");
      this.password=this.archivePassword=this.repeat="";
    } catch(err) {
      const code=err instanceof HttpErrorResponse?err.status:0;
      this.error.set(code===403?"Проверьте пароль владельца и права доступа.":code===409?"Копия уже создаётся. Попробуйте позже.":
        code===429?"Слишком много попыток. Повторите через 15 минут.":"Не удалось скачать проверенную копию. Проверьте место на сервере и подключение.");
    } finally { this.busy.set(false); }
  }
}
