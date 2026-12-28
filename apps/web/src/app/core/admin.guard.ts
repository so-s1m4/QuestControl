import { inject } from "@angular/core";
import { CanActivateFn, Router } from "@angular/router";

export const adminGuard: CanActivateFn = () => {
  try {
    const token=sessionStorage.getItem("access_token");
    const role=token ? JSON.parse(atob(token.split(".")[1])).role : null;
    if (role==="OWNER" || role==="ADMIN") return true;
  } catch {}
  return inject(Router).createUrlTree(["/"]);
};

export const workTimeGuard: CanActivateFn = () => {
  try {
    const token=sessionStorage.getItem("access_token");
    const role=token ? JSON.parse(atob(token.split(".")[1])).role : null;
    if (["OWNER","ADMIN","OPERATOR"].includes(role)) return true;
  } catch {}
  return inject(Router).createUrlTree(["/"]);
};

export const ownerGuard: CanActivateFn = () => {
  try {
    const payload = sessionStorage.getItem("access_token")?.split(".")[1];
    if (payload && JSON.parse(atob(payload.replace(/-/g,"+").replace(/_/g,"/"))).role === "OWNER") return true;
  } catch {}
  return inject(Router).createUrlTree(["/"]);
};
