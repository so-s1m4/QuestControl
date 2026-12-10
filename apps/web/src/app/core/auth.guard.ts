import { inject } from "@angular/core";
import { CanActivateFn, Router } from "@angular/router";
import { catchError, map, of } from "rxjs";
import { AuthService, hasRetiredViewerRole } from "./auth.service";

export const authGuard: CanActivateFn = () => {
  const router=inject(Router);
  const auth=inject(AuthService);
  const checkAccess=(token:string)=>{
    if(hasRetiredViewerRole(token)){
        auth.clearSession();
        return router.createUrlTree(["/login"],{queryParams:{reason:"viewer-disabled"}});
    }
    return true;
  };
  const current=sessionStorage.getItem("access_token");
  if(current)return checkAccess(current);
  if (!localStorage.getItem("refresh_token")) return router.createUrlTree(["/login"]);
  return auth.refreshAccessToken().pipe(
    map(checkAccess),
    catchError(()=>{
      auth.clearSession();
      return of(router.createUrlTree(["/login"]));
    }),
  );
};
