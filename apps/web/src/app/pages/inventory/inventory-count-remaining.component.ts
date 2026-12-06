import { Component, computed, input, output } from "@angular/core";
import { CountScanEntry } from "./inventory-count-scanner.component";

@Component({
  selector: "app-inventory-count-remaining",
  template: `
    <section>
      <h3>Осталось найти · {{ remaining().length }}</h3>
      @for (zone of zones(); track zone.key) {
        <div class="zone">
          <h4>{{ zone.name }}</h4>
          <ul>
            @for (item of zone.items; track item.asset_id) {
              <li>
                <strong>{{ item.item_name }}</strong>
                <span>{{ item.expected_storage }}</span>
                @if (item.status === "MISSING") { <small>Отмечен как отсутствующий</small> }
                @else if (canMarkMissing()) {
                  <button type="button" class="mark-missing" [disabled]="busy()" (click)="markMissing.emit(item.asset_id)">
                    Отметить отсутствующим
                  </button>
                }
              </li>
            }
          </ul>
        </div>
      } @empty {
        <p>Все предметы найдены.</p>
      }
    </section>
  `,
  styles: `
    section{display:grid;gap:10px;padding:14px;border:1px solid var(--line);border-radius:14px;background:var(--surface)}
    h3,h4,p{margin:0}h3{font-size:17px}h4{font-size:13px;color:var(--muted)}
    .zone{display:grid;gap:5px}.zone+ .zone{border-top:1px solid var(--line);padding-top:8px}
    ul{margin:0;padding:0;list-style:none}li{display:grid;gap:2px;overflow-wrap:anywhere;padding-block:5px}
    strong{font-size:14px}span,small,p{color:var(--muted);font-size:13px}
    .mark-missing{justify-self:start;min-height:36px;margin-top:3px;padding:5px 9px;border:1px solid var(--line);background:var(--surface);color:var(--ink);box-shadow:none;font-size:12px}
  `,
})
export class InventoryCountRemainingComponent {
  readonly entries = input.required<CountScanEntry[]>();
  readonly canMarkMissing = input(false);
  readonly busy = input(false);
  readonly markMissing = output<string>();
  readonly remaining = computed(() => this.entries().filter(item => item.status === "UNACCOUNTED" || item.status === "MISSING"));
  readonly zones = computed(() => {
    const zones = new Map<string, { key: string; name: string; items: CountScanEntry[] }>();
    for (const item of this.remaining()) {
      const name = item.expected_zone_name || "Без зоны";
      const key = item.expected_zone_id || name;
      const zone = zones.get(key) || { key, name, items: [] };
      zone.items.push(item);
      zones.set(key, zone);
    }
    return [...zones.values()];
  });
}
