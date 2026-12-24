import { currentLocale } from "@/shared/config/locale";
import { LocalisedStatus } from "@/views/status";

// Next's `unauthorized.tsx` file convention (experimental `authInterrupts`, the
// same flag that backs `forbidden.tsx`): rendered with a 401 whenever the
// `unauthorized()` interrupt is invoked. Not a browsable route.
//
// 401 vs 403 is "who are you" vs "not you": a missing or expired session is a 401,
// a valid session without the role is a 403. The common signed-out case never
// reaches here: every page renders for a guest behind the route gate's sign-in wall, and a
// server read refused with a 401 is only "no data" (`shared/api/server/bff.ts`). Without
// this file the interrupt would fall through to the generic error boundary and show a 500
// for what is really "please sign in again".
export default async function UnauthorizedPage() {
  return <LocalisedStatus kind="unauthorized" locale={await currentLocale()} />;
}
