import type { Translate } from "@evinvest/i18n";

import type { AmountProblem } from "@/shared/lib/money";

/** What is wrong with a typed amount. A form that sets a limit names it in its own words instead. */
export function amountProblemText(problem: Exclude<AmountProblem, "empty">, t: Translate): string {
  switch (problem) {
    case "not_a_number":
      return t("amount.notANumber", "Enter a number. Use a point for decimals and no other separators.");
    case "too_many_decimals":
      return t("amount.tooManyDecimals", "This amount has too many decimal places.");
    case "above_limit":
      return t("amount.tooLarge", "This amount is too large.");
    case "negative":
    case "zero":
      return t("amount.aboveZero", "Enter an amount above zero.");
  }
}
