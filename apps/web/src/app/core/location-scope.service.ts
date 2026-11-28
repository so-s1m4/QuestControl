import { HttpClient } from "@angular/common/http";
import { computed, inject, Injectable, signal } from "@angular/core";
import { Router } from "@angular/router";

export type SiteLocation = { id: string; name: string; external_id?: string | null };

@Injectable({ providedIn: "root" })
export class LocationScopeService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly available = signal<SiteLocation[]>([]);
  private readonly current = signal("");
  private readonly initialized = signal(false);
  private account = "";
  private latestUrl = "";

  readonly locations = this.available.asReadonly();
  readonly locationId = this.current.asReadonly();
  readonly ready = this.initialized.asReadonly();
  readonly selectedLocation = computed(() =>
    this.locations().find(location => location.id === this.locationId()) || null);

  sync(account: string, url: string) {
    this.latestUrl = url;
    if (!account) {
      this.clear();
      return;
    }
    if (account === this.account) {
      if (this.ready()) this.adoptLink();
      return;
    }

    this.account = account;
    this.available.set([]);
    this.current.set("");
    this.initialized.set(false);
    this.http.get<SiteLocation[]>("/api/locations").subscribe({
      next: locations => {
        if (this.account !== account) return;
        this.available.set(locations);
        const requested = this.requestedLocation();
        const preferred = requested && this.canSelect(requested) ? requested : this.storedLocation();
        const defaultId = locations.length === 1 ? locations[0].id : "";
        if (preferred !== null && this.canSelect(preferred)) this.remember(preferred);
        else this.current.set(defaultId);
        this.initialized.set(true);
      },
      error: () => {
        if (this.account === account) this.initialized.set(true);
      },
    });
  }

  refreshAvailableLocations(locations: SiteLocation[]) {
    if (!this.account || !this.ready()) return;
    this.available.set(locations);
    if (!this.canSelect(this.locationId())) this.remember(locations.length === 1 ? locations[0].id : "");
    this.adoptLink();
  }

  select(locationId: string) {
    if (!this.canSelect(locationId) || this.locationId() === locationId) return;
    this.remember(locationId);
    let route = this.router.routerState.root;
    while (route.firstChild) route = route.firstChild;
    void this.router.navigate([], {
      relativeTo: route, replaceUrl: true, queryParamsHandling: "merge",
      queryParams: { locationId: locationId || null, zoneId: null, check: null },
    });
  }

  clear() {
    this.account = "";
    this.available.set([]);
    this.current.set("");
    this.initialized.set(false);
  }

  private canSelect(id: string) {
    return !id || this.locations().some(location => location.id === id);
  }

  private requestedLocation() {
    return this.router.parseUrl(this.latestUrl || "/").queryParams["locationId"] as string | undefined;
  }

  private adoptLink() {
    const id = this.requestedLocation();
    if (id && this.canSelect(id)) this.remember(id);
  }

  private storageKey() { return `questcontrol.location.${this.account}`; }

  private storedLocation() {
    const key = this.storageKey();
    try {
      const saved = localStorage.getItem(key);
      if (saved !== null) return saved;
    } catch { /* Use session storage if persistent storage is unavailable. */ }
    try { return sessionStorage.getItem(key); }
    catch { return null; }
  }

  private remember(id: string) {
    this.current.set(id);
    if (!this.account) return;
    const key = this.storageKey();
    try { localStorage.setItem(key, id); }
    catch {
      try { sessionStorage.setItem(key, id); }
      catch { /* Keep the in-memory selection if storage is unavailable. */ }
    }
  }
}
