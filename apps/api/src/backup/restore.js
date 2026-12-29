"use strict";
const el=id=>document.getElementById(id);
let id,confirmToken;
const messages={
  AUTH_FAILED:"Неверный пароль или файл повреждён.",
  SCHEMA_MISMATCH:"Схема базы не совпадает. Установите ту же версию QuestControl, что и на исходном сервере.",
  NO_OWNER:"В архиве нет активного владельца.",
  ACTIVE_GAME:"Обнаружена активная игра. Восстановление заблокировано.",
  PASSWORD_LENGTH:"Проверьте пароль архива. Минимум 16 символов.",
  ARCHIVE_LIMIT:"Размер архива не должен превышать 2 ГиБ.",
  EXPIRED:"Время проверки истекло. Выберите файл заново.",
  DONE:"Восстановление уже завершено. Вернитесь в терминал.",
  BUSY:"Дождитесь окончания предыдущей операции."
};
function status(text,error=false) {
  el("status").className=error?"error":"";
  el("status").textContent=text;
}
async function post(route,data,file=false) {
  const response=await fetch("/"+route,{method:"POST",headers:{
    "Content-Type":file?"application/octet-stream":"application/json","X-Setup-Code":el("code").value.trim()
  },body:file?data:JSON.stringify(data)});
  if(response.status===403) throw Error("Проверьте код из терминала.");
  if(response.status===429) throw Error("Слишком много попыток. Повторите через 15 минут.");
  const result=await response.json();
  if(!response.ok) throw Error(messages[result.error]||"Не удалось выполнить операцию. Проверьте архив и журнал мастера.");
  return result;
}
function reset(){
  el("review").hidden=true;
  el("preview").hidden=false;
  el("confirm").checked=false;
  el("apply").disabled=true;
  confirmToken=null;
  status("");
}
for(const name of ["code","file","password"]) el(name).oninput=reset;
el("confirm").onchange=()=>{el("apply").disabled=!el("confirm").checked;};
el("restore").onsubmit=async e=>{
  e.preventDefault();
  if(confirmToken||el("fields").disabled) return;
  el("fields").disabled=true;
  try {
    status("Загрузка зашифрованного файла…");
    const file=el("file").files[0];
    if(file.size>2*1024**3) throw Error(messages.ARCHIVE_LIMIT);
    id=(await post("upload",file,true)).id;
    status("Проверка пароля, целостности и совместимости…");
    const data=await post("preview",{id,password:el("password").value});
    confirmToken=data.confirm;
    el("info").textContent=[
      "Создано "+new Date(data.created).toLocaleString("ru-RU"),
      "Локации: "+data.locations+" · Пользователи: "+data.users,
      "Сеансы: "+data.sessions+" · Брони: "+data.bookings,
      "Привязки агентов: "+data.agents+" · Таблицы: "+data.tables,
      data.go2rtc?"Файл go2rtc включён.":"Файл go2rtc нужно настроить отдельно."
    ].join("\n");
    el("review").hidden=false;
    el("preview").hidden=true;
    status("Архив проверен. Если на сервере уже есть пользователи, перед заменой сохранится копия с тем же паролем.");
  } catch(e) {status(e.message,true);}
  finally {el("fields").disabled=false;}
};
el("apply").onclick=async()=>{
  if(!confirmToken||!el("confirm").checked||el("fields").disabled) return;
  el("fields").disabled=true;
  try {
    status("Идёт восстановление. Не закрывайте страницу.");
    const result=await post("apply",{id,confirm:confirmToken,replace:true,password:el("password").value});
    el("restore").reset();
    el("restore").hidden=true;
    status("Данные восстановлены. Основной сайт пока выключен. Для запуска вернитесь в терминал и выполните ./infra/migration/quest.sh activate."+
      (result.rollback?"\nКопия прежнего состояния: "+result.rollback:""));
  } catch(e) {status(e.message,true);el("fields").disabled=false;}
};
