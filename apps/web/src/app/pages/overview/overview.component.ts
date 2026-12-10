import { Component, computed, inject, signal } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { AsyncPipe, DatePipe } from "@angular/common";
import { RouterLink } from "@angular/router";
import { toObservable } from "@angular/core/rxjs-interop";
import { catchError, of, startWith, switchMap } from "rxjs";
import { LocationScopeService } from "../../core/location-scope.service";

type DashboardDay={day:string;bookings:number};
type DashboardData={
  rooms:{id:string}[];
  bookings:{id:string;starts_at:string;customer_name:string;room_name:string;players:number|null;confirmed:boolean}[];
  deviceSummary:{status:string;total:number}[];
  myShifts:{id:string;starts_at:string;ends_at:string;location_name:string;responsibility:string}[];
  statistics:{bookings_30d:number;customers_30d:number;revenue_cents_30d:number;upcoming_7d:number;sessions_30d:number};
  recentDays:DashboardDay[];
};

@Component({
  selector: "app-overview", standalone: true, imports: [AsyncPipe, DatePipe, RouterLink],
  templateUrl: "./overview.component.html", styleUrl: "./overview.component.css"
})
export class OverviewComponent{
  private http=inject(HttpClient);
  today=new Date();
  readonly scope = inject(LocationScopeService);
  readonly revision = signal(0);
  readonly data$ = toObservable(computed(() => this.scope.ready() ? {locationId:this.scope.locationId(),revision:this.revision()} : null)).pipe(
    switchMap(request => request === null ? of(null) : this.http.get<DashboardData>("/api/dashboard", {
      params: request.locationId ? {locationId:request.locationId} : {},
    }).pipe(startWith(null), catchError(() => of("error" as const)))),
  );
  locationLabel(name:string){return name?.replace(/_/g," ")||"Локация"}
  formatCurrency(cents:number){return new Intl.NumberFormat("de-AT",{style:"currency",currency:"EUR",maximumFractionDigits:0}).format(Number(cents||0)/100)}
  recentTotal(days:DashboardDay[]){return days.reduce((sum,day)=>sum+Number(day.bookings||0),0)}
  barHeight(value:number,days:DashboardDay[]){
    return value / Math.max(1,...days.map(day=>day.bookings)) * 100;
  }
  guestLabel(count:number){
    const forms:Record<string,string>={one:"гость",few:"гостя",many:"гостей"};
    return count+" "+(forms[this.plurals.select(count)] || "гостей");
  }
  private readonly plurals=new Intl.PluralRules("ru");
  deviceCount(data:DashboardData,status:string){return Number(data.deviceSummary.find(item=>item.status===status)?.total||0)}
  fullDate(value:Date){return new Intl.DateTimeFormat("ru-RU",{weekday:"long",year:"numeric",month:"long",day:"numeric"}).format(value)}
  dayLabel(value:string){return new Intl.DateTimeFormat("ru-RU",{weekday:"short"}).format(new Date(`${value.slice(0,10)}T12:00:00`)).replace(".","")}
  bookingTime(value:unknown){
    const text=String(value||"");
    const localTime=text.match(/T(\d{2}:\d{2})/)?.[1];
    if(localTime)return localTime;
    const parsed=new Date(text);
    return Number.isNaN(parsed.getTime())?"—":new Intl.DateTimeFormat("ru-RU",{hour:"2-digit",minute:"2-digit"}).format(parsed);
  }
}
