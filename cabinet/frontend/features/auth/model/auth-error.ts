import type { Translate } from "@evinvest/i18n";

/**
 * Why a sign-in or a confirmation failed, from the word the BFF left in `?auth_error=`
 * (`cabinet/backend/README.md`, "auth_error") or concierge did after an OAuth round trip.
 * The word comes from a URL that anyone can write, so it only picks a text and is never shown.
 */
export function authErrorText(word: string, t: Translate): string {
  switch (word) {
    case "denied":
      return t("auth.error.denied", "Sign-in was cancelled, or this account is not active.");
    case "invalid":
      return t("auth.error.invalid", "This sign-in link has expired or was already used. Please sign in again.");
    case "exchange":
      return t("auth.error.exchange", "We couldn't complete the sign-in. Please try again.");
    case "disabled":
      return t("auth.error.disabled", "This account is suspended.");
    case "no_access":
      return t("auth.error.noAccess", "This account has no access to EV Invest.");
    case "unavailable":
      return t("auth.error.unavailable", "Sign-in is unavailable right now. Please try again in a minute.");
    case "bad_return":
      return t("auth.error.badReturn", "That link does not lead to a page of the cabinet, so the sign-in was not started.");
    case "session_ended":
      return t("auth.error.sessionEnded", "Your session ended before you confirmed your sign-in. Please sign in and try again.");
    case "not_confirmed":
      return t("auth.error.notConfirmed", "You did not confirm your sign-in in time, so nothing was sent. Please try again.");
    case "other_account":
      return t("auth.error.otherAccount", "You confirmed with another account. Please confirm with the account you are signed in to here.");
    case "internal":
      return t("auth.error.internal", "Something went wrong on our side. Please try again.");
    default:
      return t("auth.error.failed", "Sign-in failed. Please try again.");
  }
}
