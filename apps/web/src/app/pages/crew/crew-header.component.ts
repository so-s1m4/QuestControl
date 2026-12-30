import { Component, input, output } from "@angular/core";

@Component({
  selector: "app-crew-header",
  standalone: true,
  template: `
    <header>
      <img src="/crew/escapers.svg" width="188" height="29" alt="Escapers">
      <span class="station">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
          <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.6"/>
        </svg>
        {{station()}}
      </span>
      <div role="group" [attr.aria-label]="de()?'Sprache':'Language'">
        <button type="button" lang="de" aria-label="Deutsch" [attr.aria-pressed]="de()" (click)="german.emit(true)">DE</button>
        <button type="button" lang="en" aria-label="English" [attr.aria-pressed]="!de()" (click)="german.emit(false)">EN</button>
      </div>
    </header>
    <div class="banner" [class.compact]="compact()">
      <div class="copy">
        <div class="caption"><i></i>{{ report() ? 'Krampus House' : (de()?'Crew-Registrierung':'Crew registration') }}</div>
        <h1>{{ report() ? 'Mission' : 'Crew' }} <span>{{ report() ? 'Report' : 'Check-in' }}</span></h1>
      </div>
    </div>
  `,
  styleUrl:"./crew-header.component.css"
})
export class CrewHeaderComponent {
  de = input.required<boolean>();
  german = output<boolean>();
  station = input("St. Pölten");
  report = input(false);
  compact = input(false);
}
